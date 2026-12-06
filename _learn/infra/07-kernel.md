---
title: 算子与 Kernel 优化
dir: infra
order: 7
node: 算子与 Kernel 优化
topics: [kernel]
cover: /images/learn/infra/gemm-tiling.svg
lead: 并行策略决定了“每张卡要算什么”，kernel 决定了“这张卡算得有多快”。这一篇讲训练中最常见的融合 kernel、FlashAttention 与变长打包、Triton 编程模型、CUDA 优化的五个要点、GEMM 的分块与 Tensor Core，以及 torch.compile 和 CUDA Graph。
goals:
  - 说出 RMSNorm、RoPE、SwiGLU、交叉熵融合各省了什么，算出大词表 logits 的显存。
  - 写出一个 Triton kernel 的基本结构，说明 Triton 与 CUDA 的分工差异。
  - 解释合并访存、bank conflict、occupancy、warp divergence，以及 GEMM 分块的数据复用。
sections:
  - {t: "融合 kernel：RMSNorm、RoPE、SwiGLU、交叉熵（fused/chunked CE 避免物化大词表 logits）", id: fusion}
  - {t: "FlashAttention 系列、变长序列打包", id: flash}
  - {t: "Triton 编程模型：block 级编程、自动调优", id: triton}
  - {t: "CUDA 优化要点：合并访存、共享内存 tiling、bank conflict、occupancy、warp divergence", id: cuda}
  - {t: "GEMM 优化：分块、Tensor Core（WMMA/WGMMA）、CUTLASS", id: gemm}
  - {t: "torch.compile、CUDA Graph 减少 launch 开销", id: compile}
---

## 融合 kernel {#fusion}

逐元素和归约类算子是访存密集的：时间几乎全花在读写 HBM 上。几个这样的算子串在一起，每个都要读一遍、写一遍；融合成一个 kernel 后，中间结果留在寄存器或共享内存里，只读一次输入、写一次输出。

| 融合 | 未融合时 | 融合后 |
|:---|:---|:---|
| RMSNorm | 平方、求均值、开方、除法、乘权重：多次读写，还要保存中间结果给反向 | 一个 kernel 前向（每行一个线程块，在寄存器里归约），反向同样融合；只保存每行的 rstd |
| RoPE | 切分、乘 cos、乘 sin、旋转拼接，产生多个临时张量 | 一个 kernel 直接在 Q、K 上原地旋转 |
| SwiGLU | `silu(gate) * up` 要写出 silu 结果再读回 | 一次读 gate 和 up、写出结果；反向也融合 |
| 残差 + Norm | 加法和 Norm 分开 | 一次完成，同时输出残差和 Norm 结果 |
| 交叉熵 | 物化完整的 `[tokens, vocab]` logits、softmax、log、取目标 | 见下 |

### fused / chunked CE

大词表模型的 logits 非常大：8192 个 token × 152K 词表 × 4 字节（FP32）≈ **5 GB**，而且反向还要一份同样大小的梯度。这经常是训练显存的峰值所在。

{% include learn-fig.html src="infra/fused-ce" cap="<b>分块交叉熵。</b>按 token 分块，每块算完 logits、损失和梯度就丢掉，不物化完整的 logits。" %}

做法：把 lm_head 的矩阵乘和交叉熵融合，按 token（或按词表）分块。每一块：计算这一块的 logits → 在线计算 log-sum-exp → 得到这一块的损失 → 立即计算 `∂loss/∂logits = softmax − one_hot`，并据此算出对 hidden 的梯度和对 lm_head 权重的梯度累加 → 丢掉这一块的 logits。完整的 logits 从未出现在显存中。Liger Kernel、Apple 的 Cut Cross-Entropy 都是这类实现，能把这部分显存降低一个数量级。

## FlashAttention 系列、变长序列打包 {#flash}

### FlashAttention 系列

- **FlashAttention-1**：分块 + online softmax，不把 `n × n` 的注意力矩阵写回 HBM；反向时重算注意力矩阵。显存从 `O(n²)` 降为 `O(n)`，并且因为访存大幅减少而更快；
- **FlashAttention-2**：减少非矩阵乘的运算；在序列维上也并行（不只是 batch 和头）；调整 warp 之间的分工（Q 在 warp 间切分，避免 warp 间通过共享内存交换中间结果）。A100 上达到峰值算力的 50%–73%；
- **FlashAttention-3**：针对 Hopper：用 TMA（Tensor Memory Accelerator）异步加载数据；warp 专门化（生产者 warp 负责加载，消费者 warp 负责计算）；两组 warp 乒乓调度，让 softmax 与 GEMM 重叠；支持 FP8。H100 上 BF16 达到约 75% 的峰值。

原理推导见[架构基础 · 注意力机制]({{ '/interview/learn/foundations/02-attention/' | relative_url }})。

### 变长序列打包

训练数据长短不一，padding 到同样长度会浪费大量计算。packing 把多条样本拼接成一条长序列，但必须保证样本之间不能互相注意：

- **varlen 接口**：FlashAttention 的 `flash_attn_varlen_func` 接收拼接后的 Q、K、V 和 `cu_seqlens`（每条样本起止位置的累积和），kernel 内部按样本边界计算注意力，相当于块对角 mask，但不需要物化 mask，也不会在被屏蔽的块上浪费计算；
- **位置编码**：每条样本的 position id 要从 0 开始；
- **FlexAttention**（PyTorch）：用 Python 写出 mask 函数（如文档 mask、滑动窗口、前缀 LM），编译生成块稀疏的注意力 kernel，跳过完全被屏蔽的块。

## Triton 编程模型 {#triton}

Triton（OpenAI）是一种用 Python 写 GPU kernel 的语言，编译到 PTX。和 CUDA 的关键区别：**CUDA 的编程单位是线程，Triton 的编程单位是块（block）**。

- CUDA 中你要写每个线程做什么，自己管理共享内存、同步、合并访存、bank conflict；
- Triton 中你写的是“一个程序实例（program）处理一个数据块”，用块级的张量运算（`tl.load` 一个块、`tl.dot` 两个块、`tl.sum` 归约），由编译器决定如何映射到线程、如何使用共享内存和寄存器、如何对齐访存。

```python
@triton.jit
def rmsnorm_kernel(x_ptr, w_ptr, y_ptr, N, eps, BLOCK: tl.constexpr):
    row = tl.program_id(0)                    # 每个 program 处理一行
    cols = tl.arange(0, BLOCK)
    mask = cols < N
    x = tl.load(x_ptr + row * N + cols, mask=mask, other=0.).to(tl.float32)
    rstd = 1 / tl.sqrt(tl.sum(x * x, axis=0) / N + eps)
    w = tl.load(w_ptr + cols, mask=mask)
    tl.store(y_ptr + row * N + cols, x * rstd * w, mask=mask)
```

### 自动调优

块大小、warp 数、流水线级数（`num_stages`）对性能影响很大，最优值取决于输入形状和硬件。`@triton.autotune` 给出一组候选配置和一个 key（如矩阵的 M、N、K），首次遇到某个 key 时把所有配置都跑一遍，选出最快的并缓存。

Triton 的优点是开发快、可读性好、在大多数逐元素、归约、融合、甚至 GEMM 和注意力上能达到接近手写 CUDA 的性能；不足是对最新硬件特性（如 Hopper 的 warp 专门化）的控制力不如 CUDA/CUTLASS。`torch.compile` 的默认后端 Inductor 就是生成 Triton 代码。

## CUDA 优化要点 {#cuda}

- **合并访存（coalescing）**：一个 warp 的 32 个线程访问连续、对齐的地址时，硬件把它们合并成少数几次内存事务。如果访问是跨步的（比如按列读取一个行主序的矩阵），一次 warp 读取可能变成 32 次事务，有效带宽下降一个数量级。所以要让相邻的线程访问相邻的地址，必要时先通过共享内存转置；
- **共享内存 tiling**：把需要被多次使用的数据块从 HBM 读进共享内存，线程块内的所有线程反复使用，减少 HBM 访问。GEMM、卷积、注意力都依赖它（见下面 GEMM 部分）；
- **bank conflict**：共享内存被分成 32 个 bank，每个 bank 每周期只能服务一个地址。如果一个 warp 中多个线程访问同一个 bank 的不同地址，访问会被串行化。典型例子是按列访问一个 `32 × 32` 的共享内存数组：同一列的元素都落在同一个 bank。解决方法是填充（声明成 `32 × 33`），或者用 swizzle 的地址映射；
- **occupancy**：一个 SM 上同时驻留的 warp 数占最大值的比例。GPU 靠在 warp 之间快速切换来隐藏访存延迟（一个 warp 等数据时，另一个 warp 计算）。每个线程使用的寄存器越多、每个块使用的共享内存越多，能驻留的 warp 越少。occupancy 不是越高越好，但太低时访存延迟无法被隐藏。可以用 Nsight Compute 查看限制 occupancy 的因素；
- **warp divergence**：同一个 warp 内的线程执行到条件分支时走了不同的路径，硬件会让两条路径依次执行（不满足条件的线程闲置），效率减半。应该尽量让分支条件在 warp 内一致（比如按 warp 为单位划分任务），或者用无分支的写法（如用 mask 代替 if）。

## GEMM 优化 {#gemm}

{% include learn-fig.html src="infra/gemm-tiling" cap="<b>GEMM 分块。</b>每个线程块负责 C 的一个块，沿 K 维逐块把 A、B 读入共享内存，在寄存器中累加。" %}

### 分块

计算 `C = A × B`（`M × K` 乘 `K × N`）。如果每个线程直接从 HBM 读一行 A 和一列 B 计算 C 的一个元素，每个元素要读 `2K` 个数，总读取量 `2MNK`，远超数据本身的大小。

**分层分块**：

1. **线程块级**：每个线程块负责 C 的一个 `BM × BN` 块，沿 K 维每次把 A 的 `BM × BK` 块和 B 的 `BK × BN` 块读进共享内存；
2. **warp 级**：块内的每个 warp 负责更小的子块；
3. **线程/寄存器级**：每个线程从共享内存读数据到寄存器，计算 C 的若干个元素，结果累加在寄存器中。

每个从 HBM 读进来的元素被复用 `BM` 或 `BN` 次。块越大，复用越多，算术强度越高（约为 `BM·BN/(BM+BN)` 量级），但受共享内存和寄存器容量的限制。此外还有**双缓冲/多级流水**（在计算当前块时异步加载下一块，Ampere 的 `cp.async`、Hopper 的 TMA）、swizzle 布局避免 bank conflict、线程块的调度顺序（让相邻的块共享 L2 中的数据）。

### Tensor Core（WMMA/WGMMA）

- **WMMA**（Volta 起）：warp 级的矩阵乘加 API，一个 warp 协作完成如 `16 × 16 × 16` 的块；Ampere 上更底层的是 `mma.sync` PTX 指令；
- **WGMMA**（Hopper）：warpgroup（4 个 warp，128 个线程）级的异步矩阵乘加，可以直接从共享内存读取操作数，矩阵块更大（如 `64 × N × 16`），与 TMA 配合实现加载与计算的完全重叠。要用满 H100 的算力必须使用 WGMMA。

### CUTLASS

NVIDIA 的 C++ 模板库，把上述的分层分块、流水线、Tensor Core 指令、epilogue（GEMM 之后的融合操作，如加 bias、激活、量化）都抽象成可组合的模板。cuBLAS 的很多 kernel、FlashAttention-3、各种量化 GEMM 都基于 CUTLASS（或它的 CuTe 布局代数）构建。DeepSeek 的 DeepGEMM 则是一个精简的、专门针对 FP8 细粒度缩放的 GEMM 库。

## torch.compile、CUDA Graph {#compile}

### torch.compile

```python
model = torch.compile(model)
```

- **TorchDynamo**：在 Python 字节码层面捕获计算图（遇到无法处理的代码时打断成多个子图，称为 graph break）；
- **AOTAutograd**：提前生成反向图；
- **Inductor**：对图做算子融合（逐元素、归约融合进相邻的 kernel），生成 Triton kernel（GPU）或 C++（CPU）。

收益主要来自自动融合访存密集的算子和减少 Python 开销，训练一般能提速 10%–30%。要注意 graph break（用 `TORCH_LOGS=graph_breaks` 查看）、动态形状引起的重复编译、首次编译耗时。

### CUDA Graph

GPU 执行 kernel 前，CPU 要逐个发射（launch），每次几微秒。当 kernel 很小（小 batch、小模型、逐元素算子多）时，GPU 经常在等 CPU，时间线上表现为 kernel 之间的空隙。

CUDA Graph 把一段 kernel 序列录制下来，之后一次调用就能重放，CPU 开销从 N 次 launch 降到 1 次。限制：形状和内存地址必须固定，不能有 CPU 同步（如 `.item()`）和依赖数据的控制流。训练中的应用：`torch.compile(mode="reduce-overhead")` 自动使用；Megatron 对每层的前向和反向做 CUDA Graph；推理 decode 中几乎是标配。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
访存密集的算子要融合：RMSNorm、RoPE、SwiGLU、残差+Norm；大词表 logits 可达数 GB，用分块交叉熵不物化。FlashAttention 1/2/3 分别做了分块 + online softmax、更好的并行划分、Hopper 的 TMA 与 warp 专门化；packing 用 varlen 接口。Triton 以块为单位编程，编译器负责线程映射，autotune 选配置。CUDA 五要点：合并访存、共享内存 tiling、bank conflict（填充/swizzle）、occupancy、warp divergence。GEMM 分层分块提高复用，Hopper 用 WGMMA + TMA；CUTLASS 提供模板。torch.compile 自动融合，CUDA Graph 消除 launch 开销。
</div>
