---
title: 训练效率与排障
dir: infra
order: 8
node: 训练效率与排障
topics: [efficiency]
cover: /images/learn/infra/profile-timeline.svg
lead: “你的训练 MFU 只有 25%，怎么排查？”“训练跑着跑着卡住了怎么办？”这类问题考的是有没有真正调过大规模训练。这一篇讲 MFU 的计算、profiling 工具、常见瓶颈、慢节点、OOM 和 NCCL hang 的排查方法。
goals:
  - 写出 MFU 与 HFU 的定义，能现场算出一次训练的 MFU。
  - 会用 profiler 时间线定位六类常见瓶颈。
  - 说出慢节点、OOM、NCCL hang 各自的排查步骤。
sections:
  - {t: "MFU / HFU 定义与计算", id: mfu}
  - {t: "profiling：PyTorch Profiler、Nsight Systems/Compute；时间线分析", id: profiling}
  - {t: "常见瓶颈：通信暴露、数据加载、小 kernel、流水线气泡、负载不均、频繁同步", id: bottleneck}
  - {t: "慢节点（straggler）检测", id: straggler}
  - {t: "OOM 排查：峰值出现位置、碎片、泄漏", id: oom}
  - {t: "NCCL hang/timeout 排查", id: hang}
---

## MFU / HFU {#mfu}

**MFU（Model FLOPs Utilization）**：

$$\text{MFU} = \frac{\text{每秒处理的 token 数} \times \text{每 token 的模型 FLOPs}}{\text{卡数} \times \text{每卡峰值 FLOPS}}$$

每个 token 的训练 FLOPs ≈ `6N`（前向 2N、反向 4N），长序列时还要加上注意力的 `6 × 2 × L × s × d`（≈ `12·L·s·d`，因果 mask 下可按一半计）。

**HFU（Hardware FLOPs Utilization）**：分子用硬件**实际执行**的 FLOPs，包括激活重算多出来的那次前向。全量重算时实际是 `8N`，HFU 比 MFU 高约 1/3。

MFU 只计算“模型必须做的”运算，不会因为重算而虚高，所以是比较不同系统效率的标准指标。

**例**：Llama-3-70B 在 1024 张 H100 上训练，每秒处理 1.0M token（序列 8K）。

- 每 token FLOPs：`6 × 70e9 = 4.2e11`，注意力项 `12 × 80 × 8192 × 8192 / 2 ≈ 3.2e10`，合计约 `4.5e11`；
- 分子：`1.0e6 × 4.5e11 = 4.5e17`；
- 分母：`1024 × 989e12 ≈ 1.01e18`；
- MFU ≈ **44%**。公开报告中稠密大模型的 MFU 一般在 38%–55%，MoE 模型因为 all-to-all 和负载不均通常更低。

## profiling {#profiling}

| 工具 | 用途 |
|:---|:---|
| PyTorch Profiler | 记录 CPU 算子、CUDA kernel、显存分配；导出 Chrome trace 或在 TensorBoard 查看时间线；可以对应到 Python 代码 |
| Nsight Systems | 系统级时间线：CPU 线程、CUDA API、kernel、内存拷贝、NCCL、NVTX 标注；适合看整体的重叠和空隙 |
| Nsight Compute | 单个 kernel 的深度分析：实际带宽、算力利用率、occupancy、访存模式、bank conflict；适合优化某一个 kernel |

使用方式：只抓几步（跳过前几步的预热），`schedule(wait=1, warmup=1, active=3)`；在代码里用 NVTX 标注区间（前向、反向、优化器、通信）便于阅读。

### 时间线分析

{% include learn-fig.html src="infra/profile-timeline" cap="<b>读 profile 时间线。</b>计算流上的空白就是要优化的地方；找出空白期间 CPU、数据、通信分别在做什么。" %}

读时间线的方法：

1. 先看 **GPU 计算流有没有空白**。没有空白而 MFU 仍然低，说明 kernel 本身效率低（看 Nsight Compute）；
2. 空白期间，**通信流**是否在运行？是 → 通信没被重叠（通信暴露）；
3. 空白期间，**CPU** 在做什么？在等数据 → 数据加载瓶颈；在逐个发射 kernel → launch 开销；在执行 `.item()` 或打印 → 同步；
4. 比较多个 rank 的时间线：某个 rank 慢，其他 rank 在通信算子上等它 → 负载不均或慢节点。

## 常见瓶颈 {#bottleneck}

| 瓶颈 | 时间线上的表现 | 对策 |
|:---|:---|:---|
| 通信暴露 | 计算流空白，通信流在跑 | 分桶与重叠；调整并行配置（TP 不要跨机、增大 DP 的计算/通信比）；FSDP 预取；用 HYBRID_SHARD |
| 数据加载 | 每步开始时 GPU 空等，CPU 在读数据/tokenize | 多 worker、`pin_memory`、预取；离线 tokenize 成二进制；数据放在本地盘或高速存储 |
| 小 kernel | 大量很短的 kernel，之间有空隙 | 算子融合、torch.compile、CUDA Graph；增大 micro-batch |
| 流水线气泡 | PP 各 stage 开始和结束时有大段空闲 | 增加 micro-batch 数、交错调度、减小 PP 度 |
| 负载不均 | 某些 rank 的计算明显更长 | PP 的 stage 划分重新平衡；MoE 的专家负载均衡；packing 让各 rank 的 token 数一致 |
| 频繁同步 | CPU 端出现 `cudaStreamSynchronize`，GPU 队列被清空 | 去掉训练循环中的 `.item()`、`.cpu()`、打印 tensor；指标累积后每 N 步再同步一次 |

还有一些容易忽略的：GEMM 的形状没有对齐到 64/128 的倍数（比如词表大小 50257 改成 50304 会更快）；`torch.backends.cuda.matmul.allow_tf32` 没开；梯度裁剪中逐参数计算范数导致大量小 kernel（用 foreach/fused 实现）。

## 慢节点检测 {#straggler}

{% include learn-fig.html src="infra/straggler" cap="<b>慢节点。</b>同步训练里每一步都要等最慢的 rank。" %}

同步训练中，每一步的集合通信要等所有 rank 到齐，一个慢 rank 拖慢整个集群。万卡规模下，某张卡降频（过热、功耗限制）、某条网络链路退化、某台机器的 CPU 被其他进程占用，几乎每天都会发生。

检测方法：

- **每个 rank 的分阶段计时**：前向、反向、优化器、通信等待的时间。慢 rank 的计算时间长，而其他 rank 的“通信等待”时间长。注意不能只看通信耗时，**等别人最少的那个就是慢的那个**；
- **硬件监控**：GPU 时钟频率、温度、功耗、ECC 错误计数、PCIe/NVLink 的错误和重传（DCGM）；
- **网络测试**：定期用 nccl-tests 做分组的带宽测试，二分定位慢链路；
- **对比历史**：同一个 rank 的步时与历史基线比较，突然变慢的报警。

处理：把慢节点加入黑名单，从最近的 checkpoint 重启并替换节点（配合热备机）。

## OOM 排查 {#oom}

1. **确认峰值出现在哪**：用 memory snapshot 看显存随时间的曲线。常见的峰值位置：
   - 前向刚结束、反向刚开始时（所有激活都在）；
   - logits 和交叉熵计算时（大词表）；
   - 优化器 step 时（某些实现会临时创建完整的梯度或参数副本）；
   - 保存 checkpoint 时（gather 完整的 state dict）；
   - 第一步正常、后面某一步 OOM：可能是遇到了更长的序列（动态长度），或者是泄漏；
2. **是不是碎片**：`memory_reserved` 远大于 `memory_allocated`，OOM 报错信息里“reserved but unallocated”很大 → 碎片。设置 `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`；避免频繁分配大小差异很大的张量；
3. **是不是泄漏**：每一步的显存都比上一步多一点 → 有张量被意外保留。常见原因：把带计算图的 loss 累加到 Python 列表里（应该用 `loss.item()` 或 `.detach()`）；在全局变量或缓存里保存了中间张量；hook 里引用了张量；
4. **对症处理**：模型状态太大 → ZeRO/FSDP、更大的 TP/PP；激活太大 → 重算、SP/CP、减小 micro-batch；logits 太大 → 分块交叉熵；碎片 → expandable segments。

## NCCL hang/timeout 排查 {#hang}

**现象**：训练卡住不动，GPU 利用率显示 100%（NCCL kernel 在自旋等待），直到超时（默认 10–30 分钟）报 `Watchdog caught collective operation timeout`。

**常见原因**：

- **集合通信调用不一致**：某个 rank 少调用或多调用了一次集合通信，或者调用的顺序不同，比如在 `if rank == 0` 的分支里做了一次 all-reduce；不同 rank 的数据导致不同的控制流（比如一个 rank 跳过了某个 batch，MoE 中某个 rank 没有专家被选中而跳过通信）；
- **某个 rank 挂了或卡住**：进程崩溃、OOM、数据加载卡住、某个 rank 在做很慢的操作（保存 checkpoint）；
- **硬件或网络故障**：GPU 掉卡、IB 链路断开、网卡故障；
- **配置问题**：网卡选错（`NCCL_SOCKET_IFNAME`、`NCCL_IB_HCA`），防火墙，不同节点的 NCCL 版本不一致。

**排查步骤**：

1. **找出卡在哪里**：开启 `TORCH_NCCL_TRACE_BUFFER_SIZE` 后用 flight recorder 导出每个 rank 最近的集合通信记录，对比哪个 rank 的序号不一样、卡在哪个操作上；或者用 `py-spy dump --pid` 查看每个进程的 Python 调用栈；
2. **找出哪个 rank 有问题**：大多数 rank 卡在同一个集合通信上，少数 rank 不在 → 问题出在这些少数 rank；
3. **看日志**：`NCCL_DEBUG=INFO` 的输出、系统日志（`dmesg` 中的 Xid 错误表示 GPU 故障）、IB 链路状态（`ibstat`）；
4. **缩小范围**：用 nccl-tests 单独测试可疑的节点组合。

**预防**：设置合理的超时（`timeout` 参数）并开启异步错误处理（`TORCH_NCCL_ASYNC_ERROR_HANDLING=1`），让 hang 尽快变成报错，被自动重启机制捕获；所有 rank 的控制流保持一致；在训练框架里加 watchdog，检测到 N 分钟没有进展就主动报警并退出。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
MFU = tokens/s × 6N（+注意力项）/（卡数 × 峰值），HFU 把重算算进去。排查先看 profile 时间线：计算流有没有空白，空白时通信、CPU、数据各在干什么；六类瓶颈：通信暴露、数据加载、小 kernel、气泡、负载不均、频繁同步。慢节点：看谁等别人最少 + 硬件监控 + nccl-tests 二分。OOM：snapshot 找峰值 → 区分碎片（expandable_segments）和泄漏（loss 带图累加）→ 对症。NCCL hang：flight recorder / py-spy 找卡住的 rank 和操作，查控制流不一致、进程崩溃、Xid、网卡配置；设超时 + 异步错误处理。
</div>
