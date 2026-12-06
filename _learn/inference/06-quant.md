---
title: 量化
dir: inference
order: 6
node: 量化
topics: [quant]
cover: /images/learn/inference/smoothquant.svg
lead: 量化把权重（和激活）从 16 bit 压到 8、4 甚至更低的 bit。对 decode 来说少读一半字节就快接近一倍，对显存来说能多放一倍的 KV。这一篇从量化的基本公式讲起，覆盖数据类型、主流权重量化方法、W8A8 的离群值问题、QAT，以及怎么评测和部署。
goals:
  - 写出对称/非对称量化公式，说清各种量化粒度的取舍。
  - 讲清 GPTQ、AWQ、LLM.int8()、SmoothQuant、旋转类方法各自解决什么问题。
  - 知道 W4A16 与 W8A8 分别适合什么场景，以及量化评测的坑。
sections:
  - {t: "基础：对称/非对称、scale 与 zero-point、量化粒度（tensor/channel/group/token）", id: basics}
  - {t: "数据类型：INT8、INT4、FP8（E4M3）、NF4、FP4/MXFP4/NVFP4", id: dtypes}
  - {t: "权重量化：RTN、GPTQ（二阶补偿）、AWQ（激活感知缩放）、SpQR、QuIP#", id: weight}
  - {t: "权重+激活量化：LLM.int8()（离群值分离）、SmoothQuant（尺度迁移）、旋转（QuaRot、SpinQuant）", id: wa}
  - {t: "QAT 与量化后微调；低比特训练", id: qat}
  - {t: "KV cache 量化（见上）", id: kv}
  - {t: "评测：困惑度、下游任务、长上下文与推理任务的敏感性", id: eval}
  - {t: "部署：反量化 kernel（Marlin 等）、W4A16 vs W8A8 适用场景", id: deploy}
---

## 基础 {#basics}

{% include learn-fig.html src="inference/quant-map" cap="<b>对称与非对称量化。</b>本质都是一个线性映射，区别在零点是否固定为 0。" %}

量化把浮点数 `x` 映射到 b 位整数 `q`：

$$q = \text{clamp}\Big(\text{round}\big(\tfrac{x}{s}\big) + z,\ q_{min},\ q_{max}\Big),\qquad \hat x = s\,(q - z)$$

- **对称量化**：`z = 0`，`s = max|x| / (2^{b−1} − 1)`。INT8 时 `s = max|x|/127`。适合以 0 为中心的分布（权重）；
- **非对称量化**：`s = (max − min)/(2^b − 1)`，零点 `z` 让 `min` 映射到 0。能更充分地利用整数范围，适合偏向一侧的分布（ReLU 后的激活）；代价是计算时要额外处理零点。

**量化粒度**：多少个元素共享一组 `(s, z)`。

| 粒度 | 共享范围 | 特点 |
|:---|:---|:---|
| per-tensor | 整个张量 | 最简单、开销最小；一个离群值会拉大 scale，其他值精度全损失 |
| per-channel | 权重的每个输出通道 | 权重量化的标准做法，矩阵乘后乘一个向量即可还原 |
| per-group | 每 g 个连续元素（g = 64/128） | 4 bit 权重量化的标准做法，精度好；额外存储 scale（g=128 时约 0.125 bit/参数） |
| per-token | 激活的每一行（每个 token） | 激活量化的常用做法，运行时动态计算 |

粒度越细，误差越小，存储和计算 scale 的开销越大。

## 数据类型 {#dtypes}

| 类型 | 说明 |
|:---|:---|
| INT8 | 256 个均匀分布的值；W8A8 时可以用 INT8 Tensor Core（算力是 BF16 的 2 倍） |
| INT4 | 16 个值；通常只用于权重（W4A16），配合 per-group scale |
| FP8 E4M3 | 4 位指数 3 位尾数，最大约 448；比 INT8 动态范围大，对离群值更友好。H100 起有 FP8 Tensor Core，算力是 BF16 的 2 倍。推理通常用 E4M3；E5M2 范围更大但精度更低，训练中用于梯度 |
| NF4 | QLoRA 提出，16 个值取在标准正态分布的分位数上，适合近似正态分布的权重；没有硬件原生支持，要先反量化 |
| FP4 / MXFP4 / NVFP4 | 4 bit 浮点（E2M1，只能表示 ±0, 0.5, 1, 1.5, 2, 3, 4, 6）。MXFP4（OCP 标准）每 32 个元素共享一个 E8M0 的 2 的幂次 scale；NVFP4 每 16 个元素共享一个 FP8 E4M3 的 scale，再加一个 per-tensor 的 FP32 scale，精度更好。Blackwell（B200）有原生 FP4 Tensor Core；gpt-oss 用 MXFP4 发布了 MoE 权重 |

## 权重量化 {#weight}

只量化权重，激活保持 BF16（W4A16、W8A16）。推理时把权重反量化回 BF16 再做矩阵乘，主要收益是**减少读取的字节**，正好对应 decode 的访存瓶颈。

### RTN

Round-To-Nearest：直接四舍五入。8 bit 基本无损；4 bit per-group 对大模型尚可，对小模型、3 bit 及以下损失明显。

### GPTQ（二阶补偿）

GPTQ 逐列量化权重矩阵，**每量化一列，就调整还没量化的列来补偿这一列产生的误差**。目标是让量化后这一层的输出误差最小：

$$\min_{\hat W}\ \lVert WX - \hat WX\rVert_2^2$$

用校准数据（几百条样本）的激活 `X` 计算 Hessian `H = 2XXᵀ`。量化第 q 列产生误差 `δ` 后，其余列按 `−δ · H⁻¹_{q,:}/H⁻¹_{qq}` 更新（源自 OBS，Optimal Brain Surgeon）。GPTQ 通过固定量化顺序、批量更新和 Cholesky 分解，使 175B 模型在单卡上几个小时就能量化完。4 bit 下明显好于 RTN。

### AWQ（激活感知缩放）

AWQ 的观察：权重的重要性由**对应的激活大小**决定。约 1% 的“显著通道”（对应激活值大的输入通道）对误差影响最大。

直接对这些通道保留 FP16 会造成混合精度，硬件不友好。AWQ 的做法是**缩放**：把显著通道的权重乘以 `s > 1`、对应的激活除以 `s`（可以融合进前一个算子），乘积不变。权重变大后，它在量化网格上的相对误差变小。`s` 通过在校准数据上网格搜索 `s = s_x^α` 得到。

AWQ 不需要反向传播或二阶信息，速度快，泛化性好（不容易过拟合校准集），是目前 W4A16 最常用的方法之一。

### SpQR 与 QuIP#

- **SpQR**：把少量离群权重以高精度、稀疏的格式单独存储，其余用很小的组（如 16）量化到 3–4 bit，实现接近无损的压缩；
- **QuIP#**：先用随机 Hadamard 变换让权重“不相干”（消除离群值，分布接近高斯），再用 E8 格点码本做向量量化，2 bit 时仍然可用。代价是推理 kernel 复杂。AQLM 等加法量化方法也在 2 bit 区间。

## 权重 + 激活量化 {#wa}

W8A8 能用 INT8/FP8 Tensor Core 直接计算，**算力翻倍**，适合计算密集的场景（prefill、大 batch）。难点是激活中的**离群值**：大模型（6.7B 以上）的激活中，少数固定通道的值比其他通道大几十到上百倍。per-tensor 量化时 scale 被这几个通道撑大，其余通道几乎全部变成 0。

### LLM.int8()（离群值分离）

把激活中绝对值超过阈值（6.0）的通道挑出来，这些通道（约 0.1%）用 FP16 做矩阵乘，其余用 INT8，结果相加。精度几乎无损，但混合精度的拆分和合并开销大，速度往往比 FP16 还慢，主要用于省显存。

### SmoothQuant（尺度迁移）

{% include learn-fig.html src="inference/smoothquant" cap="<b>SmoothQuant。</b>激活的离群通道除以 s，对应的权重行乘以 s。激活变平、容易量化；权重多一点起伏，仍然好量化。" %}

激活难量化、权重好量化，那就把难度从激活“搬”到权重上：

$$Y = XW = \big(X\,\mathrm{diag}(s)^{-1}\big)\big(\mathrm{diag}(s)\,W\big)$$

每个通道的平滑系数 `s_j = max|X_j|^α / max|W_j|^{1−α}`，`α` 一般取 0.5（离群值严重的模型取更大）。`diag(s)⁻¹` 可以离线融合进前面的 LayerNorm 参数，没有运行时开销。之后激活和权重都可以用 INT8 per-tensor 或 per-token 量化。

### 旋转（QuaRot、SpinQuant）

如果对激活乘一个正交矩阵 `Q`（权重乘 `Qᵀ`，乘积不变），离群值会被“摊”到所有通道上，分布变得平坦：

$$XW = (XQ)(Q^\top W)$$

- **QuaRot**：用随机 Hadamard 矩阵做旋转。Hadamard 变换有快速算法（`O(n log n)`），大部分旋转可以合并进权重，只有少数位置需要在线计算。实现了 W4A4KV4 的全 4 bit 推理，精度损失较小；
- **SpinQuant**：旋转矩阵不再随机，而是在校准数据上学习（在正交矩阵流形上优化），效果更好。

## QAT 与量化后微调 {#qat}

前面的方法都是 PTQ（训练后量化），只用少量校准数据，不改变训练。当 bit 数很低时，PTQ 的误差很难弥补，需要训练：

- **QAT（量化感知训练）**：在训练的前向中插入“伪量化”（量化后立即反量化），让模型学会适应量化误差。round 不可导，反向用 STE（直通估计器，把 round 的梯度当作 1）。训练成本高，但低 bit 效果最好。Llama 3.2 的量化版、Gemma 3 的 QAT 版都是这样得到的；
- **量化后微调**：先 PTQ，再在少量数据上微调。如 QLoRA 式（冻结量化权重、训练 LoRA 补偿），或者只微调 scale 等少量参数（如 OmniQuant、EfficientQAT）；
- **低比特训练**：直接用低精度做训练的前向和反向。FP8 训练已经在 DeepSeek-V3 等模型上大规模使用；FP4 训练（NVFP4）是正在推进的方向。见[训练 Infra · 混合精度]({{ '/interview/learn/infra/05-precision/' | relative_url }})。

## KV cache 量化 {#kv}

KV cache 量化（FP8、INT8、KIVI 的 2-bit 方案）在 [KV Cache 篇]({{ '/interview/learn/inference/02-kvcache/' | relative_url }}#quant) 里已经讲过。要点：K 有离群通道，按通道量化；V 按 token 量化；保留最近 token 的全精度窗口。

## 评测 {#eval}

- **困惑度（PPL）**：WikiText-2、C4 上的困惑度，快速、稳定，适合方法之间的初步比较。但 PPL 的小幅变化不能说明下游没问题；
- **下游任务**：MMLU、GSM8K、HumanEval 等。注意量化的损失在不同任务上分布不均；
- **敏感任务**：
  - **长上下文**：量化误差在长序列的注意力中会累积，RULER、needle 类任务掉分比短任务明显；
  - **推理任务**：长 CoT 中一步出错就全错，数学、代码题对量化非常敏感，4 bit 量化的推理模型在 AIME 上可能掉好几个点，而 MMLU 几乎不变；
  - **多语言与小语种**：校准数据通常是英文，其他语言损失更大；
- 量化报告要说明：校准数据、量化粒度、哪些层没量化（常见做法是保留 lm_head、embedding、第一层/最后一层为高精度）。

## 部署 {#deploy}

### 反量化 kernel

W4A16 的矩阵乘：从显存读 INT4 权重，在寄存器里反量化成 FP16/BF16，再用 Tensor Core 计算。关键是反量化要融合在 GEMM kernel 里，不能先反量化写回显存再算（那样就失去了少读字节的意义）。

- **Marlin**：为 batch 较小的 W4A16 设计的高性能 kernel，通过精心的数据布局和异步加载，在 batch 16–32 以内接近 4 倍的理想加速；
- 其他：ExLlamaV2、AWQ kernel、Machete（Hopper）、TensorRT-LLM 的各种 kernel。

### W4A16 vs W8A8

| | W4A16 | W8A8（INT8 / FP8） |
|:---|:---|:---|
| 加速来源 | 少读权重字节 | 低精度 Tensor Core（算力 2 倍）+ 少读一半字节 |
| 适合 | **访存受限**：小 batch decode、在线低并发、端侧 | **计算受限**：prefill、大 batch、高吞吐服务 |
| batch 增大时 | 反量化开销占比上升，大 batch 时可能比 FP16 还慢 | 收益保持 |
| 精度 | 4 bit 需要 GPTQ/AWQ，一般损失 1 个点左右 | FP8 几乎无损；INT8 需要 SmoothQuant 等 |

实践建议：H100 及以上的卡上做在线服务，FP8 W8A8 是首选（几乎无损、实现成熟）；显存紧张或低并发时用 W4A16；对精度极其敏感的场景（推理模型）要单独评测。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
量化 `x̂ = s(q − z)`，对称 z=0，粒度越细越准（权重 per-channel/per-group，激活 per-token）。权重量化：GPTQ 用 Hessian 逐列补偿误差，AWQ 按激活大小缩放显著通道。W8A8 的难点是激活离群通道：LLM.int8() 分离、SmoothQuant 把难度迁到权重、QuaRot/SpinQuant 用旋转摊平。低 bit 用 QAT（STE）。评测要看长上下文和推理任务。W4A16 适合小 batch decode，W8A8 适合大 batch 和 prefill。
</div>
