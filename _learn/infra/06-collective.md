---
title: 集合通信
dir: infra
order: 6
node: 集合通信
topics: [comm]
cover: /images/learn/infra/collectives.svg
lead: 分布式训练的每一种并行最终都表现为几种集合通信原语。会算它们的通信量和耗时，才能判断一个并行方案是否可行、瓶颈在哪里。这一篇讲原语、等价关系、算法、代价模型、NCCL 的使用，以及计算与通信的重叠。
goals:
  - 画出六种集合通信原语的数据变化，并说出各并行方式用的是哪种。
  - 推导 ring all-reduce 的通信量，用 α–β 模型估算耗时，比较 ring、tree、分层、NVLS。
  - 知道常用的 NCCL 环境变量和计算通信重叠的手段。
sections:
  - {t: "原语：broadcast、reduce、all-reduce、reduce-scatter、all-gather、all-to-all、send/recv", id: primitives}
  - {t: "等价关系：all-reduce = reduce-scatter + all-gather", id: equiv}
  - {t: "算法：ring、tree、分层（机内 + 机间）、NVLS/SHARP（交换机内归约）", id: algos}
  - {t: "通信代价模型：α–β 模型（延迟 + 数据量/带宽）", id: cost}
  - {t: "NCCL：通信器、流、环境变量（`NCCL_DEBUG`、`NCCL_IB_HCA`、`NCCL_SOCKET_IFNAME`）", id: nccl}
  - {t: "计算通信重叠：异步算子、多 CUDA stream、分桶", id: overlap}
---

## 原语 {#primitives}

{% include learn-fig.html src="infra/collectives" cap="<b>集合通信原语。</b>左边是通信前每个 rank 持有的数据，右边是通信后。" %}

| 原语 | 结果 | 典型用途 |
|:---|:---|:---|
| broadcast | 一个 rank 的数据复制到所有 rank | 初始化时同步模型参数 |
| reduce | 所有 rank 的数据求和（或 max 等），结果只在一个 rank 上 | 汇总指标到 rank 0 |
| all-reduce | 求和结果在所有 rank 上 | DDP 梯度同步；TP 层输出求和 |
| reduce-scatter | 求和后按块切分，rank i 得到第 i 块的和 | ZeRO-2/3、FSDP 的梯度同步；SP |
| all-gather | 每个 rank 的块拼接起来，所有 rank 得到完整数据 | ZeRO-3/FSDP 收集参数；SP |
| all-to-all | rank i 把第 j 块发给 rank j（转置） | MoE 的 dispatch/combine；Ulysses |
| send/recv | 点对点 | 流水线并行的 stage 之间；Ring Attention |

## 等价关系 {#equiv}

**all-reduce = reduce-scatter + all-gather**：先 reduce-scatter，每个 rank 得到 1/N 的求和结果；再 all-gather，每个 rank 得到全部的求和结果。

这个等价关系在很多地方被利用：

- **ZeRO**：DDP 中的 all-reduce 被拆开，reduce-scatter 后每个 rank 只用自己那 1/N 的梯度更新自己那 1/N 的参数，然后 all-gather 参数。通信量和 DDP 相同，但优化器状态只存 1/N；
- **Megatron SP**：TP 出口的 all-reduce 拆成 reduce-scatter（进入按序列切分的区域）和 all-gather（回到 TP 区域）；
- ring all-reduce 的实现本身就是这两步。

## 算法 {#algos}

{% include learn-fig.html src="infra/ring-allreduce" cap="<b>Ring all-reduce。</b>N 个 rank 连成环，2(N−1) 步完成，每个 rank 发送的数据量约为 2 倍数据大小，与 N 无关。" %}

### ring

把 N 个 rank 连成一个环，数据切成 N 块：

1. **reduce-scatter 阶段**：N−1 步。每一步每个 rank 把一块发给下一个 rank，同时接收上一个 rank 的一块并加到自己对应的块上。N−1 步后每个 rank 有一块完整的和；
2. **all-gather 阶段**：N−1 步，把完整的块沿环传一圈。

每步每个 rank 发送 `S/N` 字节，共 `2(N−1)` 步，每个 rank 总发送量为 `2(N−1)S/N ≈ 2S`。**与 N 无关**，在带宽上是最优的。缺点是步数随 N 线性增长，延迟大。

### tree

用二叉树（NCCL 用双二叉树，两棵树互补以利用全部链路带宽）做 reduce 再 broadcast，步数为 `O(log N)`，延迟低。适合小消息、大规模的场景。

### 分层（机内 + 机间）

机内带宽（NVLink）远高于机间（IB）。分层 all-reduce：

1. 机内 reduce-scatter：每张卡得到机内求和后的 1/8；
2. 机间 all-reduce：8 个“同号卡”分别在 8 条轨道上做跨机 all-reduce，每条只处理 1/8 的数据，8 张网卡同时工作；
3. 机内 all-gather。

跨机传输的数据量被分散到所有网卡上，充分利用 rail-optimized 网络。

### NVLS / SHARP（交换机内归约）

把求和操作放到交换机里做：

- **SHARP**（InfiniBand 交换机）：交换机接收多个节点的数据，在交换机内完成归约后再发回去。数据只需要上行一次、下行一次，通信量减半，延迟也更低；
- **NVLS**（NVLink SHARP，H100 的 NVSwitch 支持）：在机内 NVSwitch 上做归约，机内 all-reduce 的效率显著提升。

## 通信代价模型 {#cost}

**α–β 模型**：传输 n 字节的消息耗时

$$T = \alpha + \frac{n}{\beta}$$

α 是延迟（启动开销，微秒级），β 是带宽。

**ring all-reduce**：

$$T_{ring} = 2(N-1)\alpha + 2\frac{N-1}{N}\cdot\frac{S}{\beta}$$

- 大消息（梯度同步，几百 MB）：带宽项主导，ring 接近最优；
- 小消息、大 N（TP 中 decode 阶段的 all-reduce、万卡的 DP）：延迟项 `2(N−1)α` 主导，应该用 tree 或分层算法，把延迟项降到 `O(log N)`。

**例**：7B 模型 BF16 梯度 14 GB，DDP 64 卡跨 8 台机器，分层 all-reduce 的机间部分每张卡处理 `14/8 = 1.75 GB`，每卡网卡 50 GB/s，ring 的带宽项约 `2 × 1.75 / 50 = 70 ms`。只要反向时间大于这个值并且重叠得好，通信就基本被隐藏。

**测试实际带宽**：用 nccl-tests（`all_reduce_perf`），关注 **busbw**（总线带宽，已经按算法折算，可以直接和硬件带宽比较）。H100 机内 8 卡 all-reduce 的 busbw 约 400+ GB/s，跨机 400G IB 约 40–48 GB/s 每卡。

## NCCL {#nccl}

NCCL（NVIDIA Collective Communications Library）是 GPU 上集合通信的事实标准，PyTorch 的 `torch.distributed` 以它为后端。

- **通信器（communicator）**：一组参与通信的 rank。每个进程组（TP 组、DP 组等）对应一个 NCCL 通信器。创建通信器需要所有成员参与，开销较大，所以进程组要在开始时创建好；
- **流**：NCCL 的操作在 CUDA stream 上异步执行。PyTorch 默认为每个进程组使用独立的通信 stream，与计算 stream 之间通过 event 同步；
- **常用环境变量**：

| 变量 | 作用 |
|:---|:---|
| `NCCL_DEBUG=INFO` | 打印初始化信息：用了哪些网卡、哪种传输方式（NVLink、P2P、IB、Socket）、拓扑和算法。排查性能问题的第一步，看是不是意外地走了 Socket |
| `NCCL_DEBUG_SUBSYS` | 只打印某些子系统（如 `INIT,NET`） |
| `NCCL_IB_HCA` | 指定使用哪些 IB 网卡（如 `mlx5_0,mlx5_1`），排除管理网卡 |
| `NCCL_SOCKET_IFNAME` | 指定用于建立连接（bootstrap）和 Socket 传输的网络接口（如 `eth0`），排除 docker0、lo 等 |
| `NCCL_IB_GID_INDEX` | RoCE 环境下选择正确的 GID |
| `NCCL_P2P_DISABLE` / `NCCL_SHM_DISABLE` | 禁用 P2P/共享内存，排查硬件问题时用 |
| `NCCL_ALGO` / `NCCL_PROTO` | 强制指定算法（Ring、Tree、NVLS）和协议（Simple、LL、LL128） |
| `NCCL_TIMEOUT`、`TORCH_NCCL_ASYNC_ERROR_HANDLING` | 超时与错误处理，见[训练效率与排障]({{ '/interview/learn/infra/08-efficiency/' | relative_url }}#hang) |

## 计算通信重叠 {#overlap}

理想情况下通信时间完全被计算掩盖，GPU 永远在计算。手段：

- **异步算子**：`dist.all_reduce(t, async_op=True)` 返回一个 handle，在需要结果的地方才 `handle.wait()`，中间可以做其他计算；
- **多 CUDA stream**：计算和通信放在不同的 stream 上，GPU 硬件可以同时执行；用 event 表达依赖关系，避免不必要的同步。注意通信 kernel 也要占用 SM，会稍微拖慢计算（DeepEP 等通过限制通信使用的 SM 数来控制这个影响）；
- **分桶**：DDP 和 FSDP 把梯度/参数分成桶，算完一桶就通信一桶，形成流水线；
- **预取**：FSDP 在计算第 i 层时预取第 i+1 层的参数；
- **micro-batch 交错**：把 batch 切成两半，一半计算时另一半通信（DualPipe、MoE 的 all-to-all 重叠、推理中的双 batch 重叠）；
- **算子级融合**：把 GEMM 切块，每算完一块就开始传这一块的结果（TP 的通信与 GEMM 流水化，如 Flux、Megatron 的 TP comm overlap）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
原语：all-reduce（DDP/TP）、reduce-scatter + all-gather（ZeRO/FSDP/SP）、all-to-all（MoE/Ulysses）、send/recv（PP/Ring Attention）。all-reduce = reduce-scatter + all-gather。ring 每卡发送 `2(N−1)S/N ≈ 2S`，与 N 无关但延迟 `2(N−1)α`；tree 延迟 `O(log N)`；分层先机内再机间；SHARP/NVLS 在交换机内归约。α–β 模型：`T = α + n/β`。NCCL_DEBUG=INFO 看走了哪条链路，NCCL_IB_HCA / SOCKET_IFNAME 选网卡。重叠靠异步 + 多 stream + 分桶 + 预取 + micro-batch 交错。
</div>
