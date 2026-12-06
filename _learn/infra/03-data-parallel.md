---
title: 数据并行
dir: infra
order: 3
node: 数据并行
topics: [dp]
cover: /images/learn/infra/zero-stages.svg
lead: 数据并行是最简单、也是规模最大的并行维度：每张卡算不同的数据，梯度求平均。这一篇从 DDP 的实现细节讲起，再讲 ZeRO 如何消除模型状态的冗余、FSDP1 与 FSDP2 的区别，最后讲全局 batch 与梯度累积。
goals:
  - 说清 DDP 的梯度分桶和通信重叠，以及 find_unused_parameters、no_sync 的作用。
  - 写出 ZeRO 三个阶段的显存公式和通信量（2Ψ、2Ψ、3Ψ），说明 Offload 和 ZeRO++。
  - 对比 FSDP1 与 FSDP2，解释三种分片策略和预取。
sections:
  - {t: "DP（单进程多线程，已淘汰）vs DDP（多进程）", id: dpddp}
  - {t: "DDP 细节：梯度分桶、反向与 all-reduce 重叠、`find_unused_parameters`、`no_sync` 与梯度累积", id: ddp}
  - {t: "ZeRO", id: zero}
  - {t: "FSDP", id: fsdp}
  - {t: "全局 batch 与梯度累积", id: batch}
---

## DP vs DDP {#dpddp}

**`nn.DataParallel`（DP）**：单进程多线程。主卡把模型复制到各卡、切分输入、收集输出、计算损失，再把梯度汇总到主卡更新。问题：

- Python GIL 限制了多线程的并行效率；
- 主卡负担重（收集所有输出、汇总所有梯度），显存和计算都不均衡；
- 每步都要把模型重新复制到各卡；
- 只能单机。

**`DistributedDataParallel`（DDP）**：每张卡一个进程，各自持有完整的模型副本，各自读取不同的数据。反向时通过 all-reduce 平均梯度，每个进程用相同的梯度独立更新，模型始终保持一致。没有主卡瓶颈，支持多机，是所有数据并行的基础。DP 已经被官方建议不再使用。

## DDP 细节 {#ddp}

{% include learn-fig.html src="infra/ddp-bucket" cap="<b>DDP 的梯度分桶。</b>反向从后往前产生梯度，桶满就异步 all-reduce，和剩余的反向计算重叠。" %}

### 梯度分桶

如果每个参数的梯度单独 all-reduce，几百上千次小通信的延迟开销巨大；如果等所有梯度算完再一次性 all-reduce，又无法和计算重叠。DDP 把参数按**反向的大致顺序**（参数注册的逆序）分到若干个桶里（默认 `bucket_cap_mb=25`），每个桶的梯度在一块连续内存里。

### 反向与 all-reduce 重叠

DDP 在每个参数上注册 autograd hook。某个参数的梯度算完，hook 把它标记为就绪；一个桶里的所有梯度都就绪时，立即发起这个桶的异步 all-reduce。反向继续算前面的层，同时通信在另一个 CUDA stream 上进行。反向结束时只剩最后一个桶的通信暴露在外。

### find_unused_parameters

如果某些参数在这一步的前向中没有被用到（比如条件分支、MoE 中没有被选中的专家），它们永远不会产生梯度，所在的桶永远凑不满，DDP 会一直等待，导致报错或挂起。`find_unused_parameters=True` 让 DDP 在前向结束后遍历计算图，找出没有用到的参数并直接标记为就绪。代价是每步额外遍历一次图。如果每步用到的参数集合固定，可以设 `static_graph=True` 做优化。

### no_sync 与梯度累积

梯度累积时，前 k−1 个 micro-batch 不需要同步梯度，只在最后一个 micro-batch 同步一次：

```python
for i, batch in enumerate(micro_batches):
    ctx = model.no_sync() if i < len(micro_batches) - 1 else nullcontext()
    with ctx:
        loss = model(batch).loss / len(micro_batches)
        loss.backward()
optimizer.step(); optimizer.zero_grad()
```

不用 `no_sync` 的话每个 micro-batch 都要 all-reduce 一次，通信量放大 k 倍。注意损失要除以累积步数（或按 token 数归一化），否则等效学习率会变大。

## ZeRO {#zero}

{% include learn-fig.html src="infra/zero-stages" cap="<b>ZeRO 的三个阶段。</b>逐步把优化器状态、梯度、参数切分到 N 张卡上。" %}

DDP 的问题：每张卡都存一份完整的模型状态（16Ψ 字节），N 张卡有 N 份冗余。ZeRO（Zero Redundancy Optimizer，DeepSpeed）把它们切开。

### Stage 1/2/3 切分内容与显存公式

设 N 为数据并行卡数，K = 12（FP32 主权重 + m + v）：

| | 切分内容 | 每卡显存 | 7B、N = 64 |
|:---|:---|:---|---:|
| DDP | 不切 | `(2 + 2 + K)Ψ = 16Ψ` | 112 GB |
| ZeRO-1 | 优化器状态 | `4Ψ + KΨ/N` | 29.3 GB |
| ZeRO-2 | + 梯度 | `2Ψ + (2 + K)Ψ/N` | 15.5 GB |
| ZeRO-3 | + 参数 | `(2 + 2 + K)Ψ/N` | 1.75 GB |

- **ZeRO-1**：每张卡只负责更新 1/N 的参数。反向后梯度仍然 all-reduce；每张卡用自己那份优化器状态更新自己那 1/N 参数，再 all-gather 更新后的参数；
- **ZeRO-2**：梯度用 reduce-scatter 代替 all-reduce，每张卡只拿到自己负责的那 1/N 梯度的和，其余梯度可以立即释放；
- **ZeRO-3**：参数也切分。前向、反向计算到某一层时，临时 all-gather 这一层的完整参数，用完立即释放。

### 通信量：Stage 1/2 = 2Ψ，Stage 3 = 3Ψ

以每卡发送的数据量计（ring 算法，N 较大时）：

- DDP：all-reduce Ψ 个梯度元素 = reduce-scatter Ψ + all-gather Ψ = **2Ψ**；
- ZeRO-1/2：梯度 reduce-scatter Ψ + 更新后参数 all-gather Ψ = **2Ψ**，和 DDP 相同。也就是说 ZeRO-1/2 的显存节省是“免费”的；
- ZeRO-3：前向 all-gather 参数 Ψ + 反向再 all-gather 参数 Ψ（前向后释放了）+ 梯度 reduce-scatter Ψ = **3Ψ**，是 DDP 的 1.5 倍。

### ZeRO-Offload / Infinity

- **ZeRO-Offload**：把优化器状态和优化器的计算（Adam 更新）放到 CPU 上。GPU 只做前向和反向，梯度传到 CPU，CPU 更新完再把参数传回。单卡就能训练十几 B 的模型，代价是 PCIe 传输和 CPU 计算较慢；
- **ZeRO-Infinity**：进一步把参数、梯度、优化器状态都可以卸载到 CPU 内存或 NVMe，理论上可以训练万亿参数的模型。速度受限于 NVMe 和 PCIe 带宽，主要用于资源极其有限的场景。

### ZeRO++

针对 ZeRO-3 在跨机时通信量大的问题：

- **qwZ**：all-gather 参数时把权重量化成 INT8 传输，通信量减半；
- **hpZ（层级切分）**：每台机器内保存一份完整的参数副本（只在机内切分），前向和反向的 all-gather 只在机内进行，跨机只有梯度通信；用一些显存换跨机通信；
- **qgZ**：梯度 reduce-scatter 时用 INT4 量化传输，并用分层的 all-to-all 减少量化误差的累积。

三者合起来把跨机通信量降低约 4 倍。

## FSDP {#fsdp}

{% include learn-fig.html src="infra/fsdp-flow" cap="<b>FSDP 中一层的前向和反向。</b>参数只在需要时 all-gather，用完就释放；梯度 reduce-scatter 回各自的分片。" %}

FSDP（Fully Sharded Data Parallel）是 PyTorch 原生的 ZeRO-3 实现。

### FSDP1 vs FSDP2

- **FSDP1**：按 module 包装（通常一个 Transformer 层包一个 FSDP 单元）。每个单元内的所有参数被展平并拼接成一个大的一维张量 **FlatParameter**，再均匀切成 N 份。问题：
  - 参数被展平后丢失了原来的形状和身份，对单个参数做特殊处理（不同的精度、冻结一部分参数如 LoRA、不同的优化器设置）很麻烦；
  - 切分边界可能落在一个参数的中间，state dict 的保存和加载需要复杂的转换；
- **FSDP2**（`fully_shard`）：基于 **DTensor**，**按参数切分**：每个参数单独沿第 0 维切成 N 份，仍然是一个 DTensor，保留了形状和元信息。好处：
  - 冻结部分参数、混合精度、量化等都可以按参数设置；
  - state dict 天然就是分片的 DTensor，分布式 checkpoint 简单；
  - 显存管理更确定（不依赖 `recordStream`），通信与计算的重叠更好；
  - 能和 TP（同样基于 DTensor）组合成 2D 并行。TorchTitan 使用 FSDP2。

### 分片策略

| 策略 | 切分 | 对应 |
|:---|:---|:---|
| `FULL_SHARD` | 参数、梯度、优化器状态都切 | ZeRO-3 |
| `SHARD_GRAD_OP` | 切梯度和优化器状态；前向后不释放参数（反向时不用再 all-gather） | ZeRO-2 |
| `HYBRID_SHARD` | 机内 FULL_SHARD，机间复制（机间做 DDP 式的梯度 all-reduce） | 类似 ZeRO++ 的 hpZ；跨机只有梯度通信 |
| `NO_SHARD` | 不切 | DDP |

`HYBRID_SHARD` 在大规模训练中很常用：参数的 all-gather 走机内 NVLink，只有梯度同步跨机。

### 预取、混合精度配置、checkpoint 保存

- **预取**：forward prefetch 在计算当前层时提前发起下一层的 all-gather；backward prefetch 在反向计算当前层时提前 all-gather 前一层的参数。让通信和计算重叠。代价是同时存在两层的完整参数；
- **混合精度配置**：`MixedPrecision(param_dtype=bf16, reduce_dtype=fp32, buffer_dtype=...)`：参数以 BF16 做 all-gather 和计算，梯度以 FP32 做 reduce-scatter（精度更好），分片的主参数保持 FP32；
- **checkpoint 保存**：
  - **分片保存**（`SHARDED_STATE_DICT`，或 DCP，`torch.distributed.checkpoint`）：每张卡只保存自己的分片，速度快、不需要汇集到一张卡，可以在不同卡数下重新分片加载；
  - **完整保存**（`FULL_STATE_DICT`）：把参数 all-gather 到 rank 0 再保存成普通格式，便于推理或导出，但大模型时 rank 0 的内存可能放不下，需要配合 `offload_to_cpu`、`rank0_only`。

## 全局 batch 与梯度累积 {#batch}

**全局 batch = micro-batch × 梯度累积步数 × 数据并行度**。

例：全局 batch 要 1024 条（每条 4096 token，即 4M token），数据并行 64 张卡，每张卡 micro-batch 只能放 2 条，则梯度累积步数 = `1024 / (2 × 64) = 8`。

要点：

- 全局 batch 由优化需要决定（见[预训练 · 训练配方]({{ '/interview/learn/pretrain/03-recipe/' | relative_url }})），micro-batch 由显存决定，累积步数是两者之间的调节量；
- 增加数据并行度时，如果保持全局 batch 不变，累积步数相应减少；保持 micro-batch 不变而增大全局 batch，则需要相应调整学习率；
- 梯度累积不增加显存（只需要存累积的梯度），但会增加 PP 的有效 micro-batch 数（降低气泡率）；
- 损失归一化要正确：按 token 平均时，要用全局 batch 内的总有效 token 数做分母，而不是每个 micro-batch 各自平均后再平均。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
DDP 多进程、梯度分桶 + hook 触发异步 all-reduce 与反向重叠；未用参数要 find_unused_parameters；梯度累积用 no_sync。ZeRO-1/2/3 依次切优化器、梯度、参数，每卡显存 `4Ψ+12Ψ/N`、`2Ψ+14Ψ/N`、`16Ψ/N`；通信 2Ψ、2Ψ、3Ψ。Offload 把优化器搬到 CPU；ZeRO++ 量化通信 + 机内副本。FSDP2 基于 DTensor 按参数切，比 FSDP1 的 FlatParameter 灵活；HYBRID_SHARD 机内切、机间复制。全局 batch = micro × 累积 × DP。
</div>
