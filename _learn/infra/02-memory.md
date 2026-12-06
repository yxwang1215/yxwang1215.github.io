---
title: 显存分析
dir: infra
order: 2
node: 显存分析
topics: [memory]
cover: /images/learn/infra/mem-breakdown.svg
lead: “训练一个 7B 模型要多少显存”几乎是 Infra 面试的必考题。这一篇把显存拆成模型状态、激活、临时与杂项三部分，给出每一项的公式和例子，再讲降低激活的手段和排查显存的工具。
goals:
  - 写出混合精度 Adam 下每参数 16 字节的构成，并能换算任意模型的模型状态显存。
  - 推导每层激活 `sbh(34 + 5as/h)` 字节的来源，说出各种降激活手段的效果。
  - 会用 memory_summary 和 memory snapshot 定位显存峰值。
sections:
  - {t: "模型状态：参数、梯度、优化器状态（16 字节/参数混合精度 Adam）", id: states}
  - {t: "激活：每层 `s·b·h·(34 + 5·a·s/h)` 字节；随 batch 与序列长度线性（注意力项二次）", id: activation}
  - {t: "临时 buffer、通信 buffer、CUDA context、碎片", id: misc}
  - {t: "降激活：激活重算（全量/选择性）、FlashAttention、序列并行、激活卸载", id: reduce}
  - {t: "显存分析工具：`torch.cuda.memory_summary`、memory snapshot", id: tools}
---

{% include learn-fig.html src="infra/mem-breakdown" cap="<b>7B 模型训练的显存构成。</b>模型状态与 batch 无关，激活随 batch 和序列长度增长。" %}

## 模型状态 {#states}

设参数量为 Ψ。混合精度 + AdamW 下，每个参数要存：

| 项 | 精度 | 字节 |
|:---|:---|---:|
| 参数（前向、反向用） | BF16 | 2 |
| 梯度 | BF16 | 2 |
| 主权重（优化器更新用） | FP32 | 4 |
| Adam 一阶矩 m | FP32 | 4 |
| Adam 二阶矩 v | FP32 | 4 |
| **合计** | | **16** |

为什么要 FP32 主权重：学习率乘梯度得到的更新量往往远小于参数本身（比如 `1e-4 × 1e-3`），在 BF16 下加到参数上会被舍入掉（BF16 只有 8 位有效数字）。所以更新在 FP32 主权重上做，再转成 BF16 用于下一步前向。

**例**：7B 模型，`7 × 16 = 112 GB`，一张 80 GB 的卡连模型状态都放不下，必须用 ZeRO/FSDP 切分。70B 模型需要 1120 GB，至少要 14 张 80 GB 卡才能放下模型状态。

变体：

- 有些框架梯度用 FP32 累加（梯度累积时更精确），梯度变成 4 字节，合计 18 字节；
- 不保留单独的 BF16 参数副本（前向时从 FP32 转换），合计 14 字节；
- 8-bit Adam 把 m、v 量化到 8 bit，优化器部分从 12 字节降到 6 字节；
- 纯 BF16 训练（不要 FP32 主权重，配合 Kahan 求和或随机舍入）可以降到 8 字节左右。

## 激活 {#activation}

反向传播需要前向的中间结果，这些都要保存到反向时使用。Megatron 的论文（Korthikanti et al. 2022）给出了一个 Transformer 层在 BF16 下需要保存的激活字节数：

$$\text{每层激活} = s\,b\,h\Big(34 + 5\frac{a\,s}{h}\Big)$$

`s` 是序列长度，`b` 是 micro-batch，`h` 是隐藏维度，`a` 是注意力头数。

**34 从哪来**（单位：`sbh` 字节）：

- 注意力块共 `11sbh + 5as²b`：QKV 投影的输入 2，Q 和 K 用于计算分数 4，softmax 的输出 `2as²b`，softmax 的 dropout mask `as²b`，dropout 的输出 `2as²b`，V 2，输出投影的输入 2，输出 dropout 的 mask 1；
- MLP 块共 `19sbh`：第一个线性层的输入 2，GeLU 的输入 8（中间维 4h），GeLU 的输出（第二个线性层的输入）8，dropout mask 1；
- 两个 LayerNorm 的输入各 2，共 4。

合计 `34sbh + 5as²b`。**`5as²b` 是注意力矩阵相关的项**，随序列长度平方增长。

**例**：7B 模型（`h = 4096`，`a = 32`，32 层），`s = 4096`，`b = 1`：

- 线性项：`34 × 4096 × 4096 ≈ 0.57 GB` 每层；
- 平方项：`5 × 32 × 4096² ≈ 2.7 GB` 每层；
- 32 层合计约 104 GB。

这个公式是针对使用 dropout、未使用 FlashAttention 的 GPT 结构推导的。现代模型（SwiGLU、无 dropout、FlashAttention）的系数不同：FlashAttention 不保存注意力矩阵，平方项消失；SwiGLU 的中间维和激活数量不同。面试中重要的是会推导：**列出反向需要的张量，乘以各自的大小**。

结论：

- 激活与 `b × s` 成正比（加上平方项）；
- 长序列时激活远大于模型状态，这时显存的瓶颈是激活而不是参数。

## 临时 buffer 与杂项 {#misc}

- **临时 buffer**：计算过程中临时分配的张量，如 logits（`b × s × vocab`，大词表下非常大：`8K × 152K × 4 字节 ≈ 5 GB`）、梯度裁剪时的范数计算、优化器 step 时的中间结果；
- **通信 buffer**：NCCL 的缓冲区；DDP 的梯度桶（和梯度大小相当）；FSDP all-gather 得到的完整参数（一到两层的完整参数）；
- **CUDA context**：每个进程初始化 CUDA 就要占几百 MB 到 1 GB 多（包括 cuBLAS、cuDNN 的 workspace）；
- **碎片**：PyTorch 的缓存分配器按块管理显存。大小不一的张量反复分配释放后会产生碎片：总空闲很多，但没有足够大的连续块，表现为“显存没满却 OOM”。`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` 能明显减少碎片。

## 降激活 {#reduce}

{% include learn-fig.html src="infra/recompute" cap="<b>激活重算。</b>只保存检查点处的激活，反向时从检查点重新前向一遍。" %}

| 方法 | 做法 | 效果 | 代价 |
|:---|:---|:---|:---|
| 全量重算 | 每层只保存输入，反向时重新计算整层的前向 | 每层激活降到 `2sbh` | 多一次前向，计算量 ×4/3（前向 1 + 反向 2 → 前向 2 + 反向 2） |
| 选择性重算 | 只重算注意力中 softmax、dropout 等“占显存多、计算便宜”的部分 | 去掉 `5as²b` 项，额外计算只有几个百分点 | 需要按算子挑选 |
| FlashAttention | 不保存注意力矩阵，反向时分块重算 | 去掉 `5as²b` 项，而且更快 | 几乎无代价，已是标配 |
| 序列并行（SP） | TP 区域外的 Norm、Dropout 按序列切到 t 张卡 | 激活整体降到约 `1/t` | 通信量不变（all-reduce 拆成 reduce-scatter + all-gather） |
| 上下文并行（CP） | 整个序列切到多张卡 | 激活按 CP 度线性下降 | 注意力需要环形通信 K/V |
| 激活卸载 | 把激活拷到 CPU 内存，反向时再拷回 | 释放 GPU 显存 | 受 PCIe 带宽限制，需要和计算重叠 |

Megatron 的论文报告：**SP + 选择性重算**可以把激活显存降低约 5 倍，而额外的计算开销只有约 3%，相比全量重算的 30%+ 开销是巨大的改进。

## 显存分析工具 {#tools}

- **`torch.cuda.memory_allocated()` / `max_memory_allocated()`**：当前和峰值的张量占用；`memory_reserved()` 是缓存分配器向 CUDA 申请的总量，两者之差是缓存的空闲块（包括碎片）；
- **`torch.cuda.memory_summary()`**：打印分配器的详细统计：各种大小的块数量、分配/释放次数、OOM 次数。用于判断是不是碎片问题；
- **memory snapshot**：

```python
torch.cuda.memory._record_memory_history(max_entries=100000)
# ... 跑几步训练 ...
torch.cuda.memory._dump_snapshot("snapshot.pickle")
```

把文件拖到 PyTorch 的网页可视化工具（pytorch.org/memory_viz）里，可以看到随时间变化的显存占用，每个分配块的调用栈。能清楚地看到峰值出现在哪个操作（常见：前向结束、反向开始的那一刻；优化器 step 时；logits 计算时）、哪些张量本应被释放却还活着（泄漏）。

- 还可以用 `nvidia-smi` 看进程级占用（包括 CUDA context 和其他进程），但它看不到 PyTorch 内部的分配细节。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
模型状态每参数 16 字节：BF16 参数 2 + BF16 梯度 2 + FP32 主权重 4 + Adam m 4 + v 4，7B 即 112 GB。激活每层 `sbh(34 + 5as/h)` 字节，线性项来自各算子输入和 mask，平方项来自注意力矩阵；长序列时激活是大头。另有 logits、通信 buffer、CUDA context、碎片。降激活：FlashAttention 和选择性重算去掉平方项，SP/CP 按卡数切，全量重算多 1/3 计算，卸载受 PCIe 限制。工具：memory_summary 看碎片，memory snapshot 看峰值和调用栈。
</div>
