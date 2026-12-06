---
title: 注意力与 Kernel
dir: inference
order: 8
node: 注意力与 Kernel
topics: [engine]
cover: /images/learn/inference/flashdecoding.svg
lead: 推理引擎的性能最终落在 kernel 上。prefill 和 decode 的注意力需要不同的 kernel；PagedAttention 要处理不连续的显存；decode 的小 kernel 被 launch 开销拖累；MLA 和 MoE 又各有专门的实现。这一篇逐个讲清楚。
goals:
  - 说明 FlashAttention 为什么快，以及 decode 时为什么还需要 FlashDecoding。
  - 解释 PagedAttention kernel 和 FlashInfer 的设计要点。
  - 说出 CUDA Graph、融合算子、FlashMLA、grouped GEMM 分别解决什么问题。
sections:
  - {t: "FlashAttention（prefill）、FlashDecoding（decode 时沿 KV 序列维切分并行）", id: flash}
  - {t: "PagedAttention kernel、FlashInfer", id: paged}
  - {t: "融合算子、CUDA Graph（decode 小 kernel 的 launch 开销）", id: graph}
  - {t: "MLA 推理 kernel（FlashMLA）、MoE grouped GEMM", id: mla}
---

## FlashAttention 与 FlashDecoding {#flash}

### FlashAttention（prefill）

标准注意力要把 `n × n` 的分数矩阵 `S = QKᵀ` 写回显存，再读出来做 softmax，再写回、再读出来乘 V。序列长时这几次显存读写成为瓶颈，而且 `O(n²)` 的显存占用限制了长度。

FlashAttention 的做法：

- **分块（tiling）**：把 Q、K、V 切成小块加载到片上 SRAM（共享内存），在 SRAM 里完成 `QKᵀ`、softmax、乘 V；
- **online softmax**：softmax 需要整行的最大值和求和。FlashAttention 按块遍历 K、V，维护当前的行最大值 `m` 和归一化项 `ℓ`，遇到新块时用 `e^{m_old − m_new}` 修正之前的累加结果。这样不需要完整的一行就能得到精确的 softmax；
- **不存注意力矩阵**：反向传播时重新计算，用计算换访存。

结果是显存读写从 `O(n²)` 降到 `O(n²d²/M)`（M 是 SRAM 大小），注意力的显存占用变成线性。它是**精确**计算，不是近似。FlashAttention-2 改进了并行划分（沿序列维也并行）和 warp 间分工；FlashAttention-3 针对 Hopper 使用 TMA 异步加载、WGMMA 和 warp 专门化，让 softmax 与矩阵乘重叠，并支持 FP8。

原理推导见[架构基础 · 注意力机制]({{ '/interview/learn/foundations/02-attention/' | relative_url }})。

### FlashDecoding（decode）

{% include learn-fig.html src="inference/flashdecoding" cap="<b>FlashDecoding。</b>decode 时 query 只有一个；把长 KV 切成多段交给不同的 SM 并行计算，最后用 log-sum-exp 合并。" %}

FlashAttention 的并行维度是 `batch × head × query 块`。decode 时每个请求只有 1 个 query：

- batch = 1、32 个头时只有 32 个线程块，而 H100 有 132 个 SM，大部分 SM 闲着；
- 长上下文时每个线程块要串行遍历几万个 KV，单块耗时很长。

**FlashDecoding** 增加一个并行维度：**沿 KV 序列切分**。

1. 把 KV 切成 S 段，每段由一个线程块计算局部注意力，得到局部输出 `o_s`、局部最大值 `m_s` 和局部求和 `ℓ_s`；
2. 用一个小的归约 kernel 合并：

$$M = \max_s m_s,\qquad o = \frac{\sum_s e^{m_s - M}\,\ell_s\,o_s}{\sum_s e^{m_s - M}\,\ell_s}$$

这和 online softmax 是同一个数学原理，只是把“串行合并”变成了“并行计算再一次合并”。长上下文、小 batch 的 decode 注意力能加速数倍。FlashDecoding++ 进一步用预估的统一最大值省掉同步。

## PagedAttention kernel 与 FlashInfer {#paged}

### PagedAttention kernel

PagedAttention 中一个请求的 KV 分散在不连续的物理块里。kernel 需要：

- 每个线程块（负责一个请求的一个头）先读块表，按逻辑顺序找到每个物理块的地址；
- 逐块加载 K、V 计算注意力，块内是连续的，块间通过块表间接寻址；
- 块大小是权衡：太小时间接寻址和加载效率低，太大时内部碎片多。vLLM 默认 16 个 token。

vLLM 最早的 PagedAttention kernel 是专门为 decode 写的；现在 vLLM 的后端可以选 FlashAttention（支持分页的 KV）、FlashInfer 等。

### FlashInfer

FlashInfer 是一个专门面向推理服务的注意力 kernel 库，被 SGLang、vLLM 等引擎使用：

- **统一的 KV 格式**：用块稀疏矩阵（BSR）表示分页 KV、基数树中的共享前缀等各种布局，一套 kernel 处理所有情况；
- **共享前缀优化（cascade attention）**：很多请求共享一个长系统提示时，先对共享部分一次性计算所有请求的注意力（相当于一个 query 很多的 prefill 式计算，算术强度高），再分别计算各自独有的部分，最后用 log-sum-exp 合并；
- **JIT 编译与可定制**：支持不同的头维度、mask、logits 变换（如 soft-cap）、位置编码，按需生成 kernel；
- **负载均衡调度**：一个 batch 中的请求长度差异很大，FlashInfer 在 CPU 上预先计算好工作划分，让每个 SM 的工作量均衡，并且与 CUDA Graph 兼容。

## 融合算子与 CUDA Graph {#graph}

### 融合算子

decode 时每个算子处理的数据都很少，很多算子（RMSNorm、RoPE、残差加法、激活函数）是纯访存的：读一遍、算一点、写一遍。把它们融合成一个 kernel，中间结果留在寄存器里，省掉多次显存读写和 kernel 启动。常见的融合：

- RMSNorm + 残差加法（`h = h + x; y = RMSNorm(h)` 一次完成）；
- QKV 投影 + RoPE + 写入 KV cache；
- SwiGLU 的 gate 和 up 合并成一个 GEMM，激活和逐元素乘融合；
- all-reduce + RMSNorm（TP 时）；
- 采样：top-k / top-p 的排序与采样融合（FlashInfer 的无排序采样 kernel）。

### CUDA Graph

**问题**：一次 decode 前向要启动数百上千个 kernel（每层十几个 × 几十层）。每次 kernel launch 有几微秒的 CPU 开销，而小 batch 下很多 kernel 本身只跑几微秒。结果 GPU 经常在等 CPU 发射下一个 kernel，Python 端的开销更大。

**CUDA Graph** 把一整段 kernel 序列录制成一个图，之后一次调用就能重放整个图，CPU 开销从几百次 launch 降到一次。decode 小 batch 时可以带来 1.5–3 倍的提速。

限制和做法：

- 图里所有张量的**地址和形状必须固定**。所以要预先为一组离散的 batch size（如 1, 2, 4, 8, …, 256）分别录制图，实际 batch 向上补齐到最近的录制尺寸；
- 输入要先拷进图使用的固定缓冲区；
- 动态的部分（如注意力的变长序列）要用支持 CUDA Graph 的 kernel（参数通过固定地址的缓冲区传入）；
- prefill 的形状变化太大，一般不用 CUDA Graph（而且 prefill 本身是计算密集的，launch 开销占比小）。

`torch.compile`（mode="reduce-overhead"）也可以自动生成融合 kernel 并使用 CUDA Graph。

## MLA 推理 kernel 与 MoE grouped GEMM {#mla}

### FlashMLA

MLA 推理时只缓存压缩后的潜向量 `c`（512 维）和解耦的 RoPE 键（64 维）。利用矩阵吸收，`W_UK` 被吸收进 query 一侧，`W_UV` 被吸收进输出投影一侧，注意力直接在潜空间里计算：所有头共享同一份 K（就是 `c`），相当于一个 128 个 query 头、1 个 KV 头的 MQA，头维度 576（K）/ 512（V）。

这种形状和普通注意力 kernel 的假设很不一样：头维度大、所有头共享 KV，算术强度比 GQA 高得多（每读一次 KV 被 128 个头使用），decode 注意力可以从访存受限变成接近计算受限。

**FlashMLA**（DeepSeek 开源）是针对 Hopper 的 MLA decode kernel：支持分页 KV（块大小 64）、变长序列，在 H800 上达到约 3000 GB/s 的访存带宽（访存受限配置）和 580 TFLOPS 的算力（计算受限配置）。

### MoE grouped GEMM

MoE 层中，一个 batch 的 token 被路由到不同的专家，每个专家要处理的 token 数不同，各自做一个 `[n_i, d] × [d, d_ff]` 的矩阵乘。

- **朴素做法**：循环 E 个专家，每个启动一次 GEMM。专家多（256 个）时 kernel 启动开销大，而且很多专家只分到几个 token，单个 GEMM 效率很低；
- **grouped GEMM**：一个 kernel 同时计算多个大小不同的矩阵乘。先按专家对 token 排序（permute），记录每个专家的起止位置，然后一个 kernel 内按组分配线程块。CUTLASS、Triton 都有实现；
- **配套操作**：permute（按专家重排 token）和 unpermute（算完后按原顺序放回并按门控权重加权求和），这两步也要融合优化；
- DeepSeek 开源的 **DeepGEMM** 提供 FP8 的 grouped GEMM，支持两种布局：prefill 用的连续布局（token 按专家连续排列）和 decode 用的 mask 布局（每个专家固定容量 + 有效数量的 mask，配合 CUDA Graph）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
FlashAttention 分块 + online softmax，不写 `n×n` 矩阵，精确且显存线性；decode 时 query 只有 1 个、并行度不够，FlashDecoding 沿 KV 长度切分并行，再用 log-sum-exp 合并。PagedAttention kernel 按块表间接寻址；FlashInfer 用块稀疏格式统一各种 KV 布局，支持共享前缀的 cascade attention。decode 小 kernel 受 launch 开销拖累，用算子融合和 CUDA Graph（按离散 batch size 预录制）解决。MLA 吸收矩阵后变成 128 头共享 KV 的 MQA，FlashMLA 专门优化；MoE 用 grouped GEMM 一次算所有专家。
</div>
