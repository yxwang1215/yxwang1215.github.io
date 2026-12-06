---
title: 训练配方
dir: pretrain
order: 3
node: 训练配方
topics: [optim, scaling]
cover: /images/learn/pretrain/lr-schedules.svg
lead: 配方就是那一串超参数：优化器、学习率曲线、batch size、初始化、正则。每一项背后都有一个具体的理由。这一篇把这些理由讲清楚，面试时被问“为什么 β2 是 0.95”才答得上来。
goals:
  - 写出 AdamW 的更新公式，解释大模型常用的 β1、β2、ε、权重衰减取值。
  - 算出混合精度 Adam 每参数的显存，知道 Adafactor、Lion、Muon 等优化器各自的卖点。
  - 比较 cosine、WSD、常数学习率 + 检查点平均。
  - 说清 batch size 与学习率的关系、初始化缩放和 μP 的动机。
sections:
  - {t: "优化器", id: optim}
  - {t: "学习率调度", id: lr}
  - {t: "Batch size", id: batch}
  - {t: "初始化", id: init}
  - {t: "正则", id: reg}
---

## 优化器 {#optim}

### AdamW

Adam 为每个参数维护梯度的一阶矩 `m`（动量）和二阶矩 `v`（梯度平方的滑动平均），用 `v` 给每个参数自适应地缩放步长：

$$m_t = \beta_1 m_{t-1} + (1-\beta_1) g_t,\qquad v_t = \beta_2 v_{t-1} + (1-\beta_2) g_t^2$$

$$\hat m_t = \frac{m_t}{1-\beta_1^t},\quad \hat v_t = \frac{v_t}{1-\beta_2^t},\qquad \theta_t = \theta_{t-1} - \eta\Big(\frac{\hat m_t}{\sqrt{\hat v_t}+\epsilon} + \lambda\,\theta_{t-1}\Big)$$

AdamW 的 “W” 是**解耦权重衰减**：原始 Adam 把 L2 正则加进梯度，衰减项也会被 `√v` 缩放，梯度大的参数反而衰减得少。AdamW 把衰减直接作用在参数上，与自适应缩放分开。

大模型的常见取值及原因：

- **β1 = 0.9**：动量的标准值。
- **β2 = 0.95**（而不是默认的 0.999）：0.999 意味着 `v` 记住约 1000 步的历史，梯度分布突然变化时（比如遇到异常数据），`v` 反应太慢，更新量会瞬间过大，引发 loss spike。0.95 只记约 20 步，反应更快、更稳定。
- **ε = 1e-8**（有时更小）：防止除零。对梯度非常小的参数，ε 的大小会影响有效学习率；有报告发现在大规模训练时 ε 过大会让部分参数几乎不更新。
- **权重衰减 0.1**：GPT-3 以来的惯例。一般不对 bias、Norm 参数、embedding 做衰减。

### Adam 的显存

`m` 和 `v` 在 FP32 下各 4 字节/参数。加上混合精度训练的 BF16 权重（2 字节）、BF16 梯度（2 字节）、FP32 主权重（4 字节），每个参数共 **16 字节**。

{% include learn-fig.html src="pretrain/adam-memory" cap="<b>每参数 16 字节。</b>其中 12 字节是优化器相关的状态，这正是 ZeRO-1 首先切分的部分。" %}

7B 模型仅这些就要 112GB，比一张 80GB 的卡还大，所以分布式训练必须切分优化器状态（ZeRO / FSDP，见 Infra 篇）。

### 其他优化器

- **Adafactor**：把二阶矩矩阵 `v`（`m × n`）分解成行向量和列向量的外积，显存从 `O(mn)` 降到 `O(m + n)`，可以不用动量。T5、PaLM 用过。
- **Lion**（Google 用程序搜索发现）：只用动量的**符号**更新，`θ ← θ − η·sign(β₁m + (1−β₁)g)`。只存 `m`，省一半优化器显存；更新量各维度大小相同，需要比 AdamW 小 3–10 倍的学习率。
- **Sophia**：用 Hessian 对角线的轻量估计做预条件，并对更新量裁剪。论文报告 GPT-2 规模上步数减半，但在更大规模上的复现结论不一。
- **Muon**：对二维权重矩阵，先算动量，再用几步 Newton–Schulz 迭代把动量矩阵**正交化**（近似把它的奇异值都变成 1），用正交化后的矩阵更新。直觉是：Adam 的更新矩阵通常被少数几个方向主导，正交化让所有方向都得到更新。Moonshot 的 Moonlight 和 Kimi K2 报告在大规模训练中样本效率约为 AdamW 的 2 倍。embedding、输出层和一维参数仍用 AdamW。
- **Shampoo / SOAP**：用梯度的左右协方差矩阵做完整的矩阵预条件（二阶方法的近似），效果好但计算开销大；SOAP 在 Shampoo 的特征基底里运行 Adam，更稳定。

### 2026：Muon 走到万亿参数（MuonClip）

Kimi K2 用 Muon 在 15.5T token 上训练了 1T 参数的 MoE，全程没有 loss spike。直接放大 Muon 时遇到的问题是部分注意力头的 logit（`q·k/√d`）持续增大，最终引发 spike。K2 的 **MuonClip** = Muon + **QK-Clip**：每步更新后统计每个头的最大注意力 logit，超过阈值 τ 时把该头的 `W_q`、`W_k` 各乘以 `√(τ/max)`，只作用于出问题的头，不改变前向结构。报告中 QK-Clip 主要在训练早期对少量头生效，之后基本不再触发。为什么不用 QK-Norm，见“训练稳定性”一篇。

## 学习率调度 {#lr}

{% include learn-fig.html src="pretrain/lr-schedules" cap="<b>cosine 与 WSD。</b>cosine 必须事先确定总步数；WSD 在平台期任意时刻都能分叉出一个衰减段。" %}

### warmup

训练初期参数是随机的，梯度很大且方向不稳定；Adam 的 `v` 估计在最初几步也不准。直接用大学习率容易发散。线性 warmup 在前几百到几千步内把学习率从 0 线性升到峰值。

### cosine 衰减

warmup 之后按余弦曲线从峰值衰减到峰值的约 10%：

$$\eta_t = \eta_{\min} + \tfrac12(\eta_{\max}-\eta_{\min})\big(1+\cos(\pi t/T)\big)$$

它是 GPT-3、Llama 等模型的默认选择。缺点是**必须事先确定总步数 T**：想训更久就要从头重来；而且只有训到终点那一刻的模型才是“完成”的。

### WSD 与退火

WSD（Warmup-Stable-Decay，MiniCPM 推广）分三段：warmup、长时间恒定的峰值学习率、最后 10%–20% 快速衰减。好处：

- 稳定段可以无限延长，不用事先定总步数；
- 从稳定段任意一个 checkpoint 分叉出一个短的衰减，就得到一个“完成”的模型，一次训练可以产出多个预算下的模型，做 scaling 实验很方便；
- 衰减阶段正好换成高质量数据做**退火**，模型在学习率下降时对数据印象最深。

实验上 WSD 的最终 loss 与 cosine 相当或更好。DeepSeek、MiniCPM 等都采用了类似的多段调度。

### 常数学习率 + 检查点平均

另一种不衰减的思路：一直用常数学习率，把最后若干个 checkpoint 的权重取平均（或维护 EMA）。权重平均能起到类似学习率衰减的效果，因为它平均掉了参数在最优点附近的震荡。Llama 3 在退火阶段结束后也对 checkpoint 做了平均。

## Batch size {#batch}

### 按 token 计与 ramp-up

大模型的 batch size 通常按**每步 token 数**计：GPT-3 用 3.2M token，Llama 2 用 4M，Llama 3 405B 用到 16M。很多训练从较小的 batch 开始，逐步增大（batch ramp-up），比如 Llama 3 405B 从 4M（序列长 4K）开始，训到 252M token 时加到 8M，2.87T token 时到 16M。

原因来自 critical batch size：训练早期梯度信号强、噪声小，大 batch 是浪费；后期 loss 降低、梯度噪声相对变大，更大的 batch 才能有效利用。

### 与学习率的关系

经验规则：

- **线性缩放**（Goyal et al., SGD）：batch 翻倍，学习率翻倍。
- **平方根缩放**（更适用于 Adam）：batch 翻倍，学习率乘 √2。

这些规则只在 batch 远小于 critical batch size 时近似成立。超过之后，增大学习率不能补偿，还可能发散。所以大模型实践中，最优学习率和 batch size 是作为一对超参用小规模实验拟合出来的，而不是用规则换算。

## 初始化 {#init}

### 小方差初始化与残差缩放

常见做法是权重从 `N(0, 0.02²)` 初始化（GPT-2 的惯例），或按 `1/√d` 缩放。

残差网络有一个特殊问题：每层输出都加到残差流上，L 层之后方差会累加到初始的约 `2L` 倍（每层有注意力和 FFN 两个子层）。GPT-2 的做法是把每个残差分支**输出投影层**（注意力的 `W_O`、FFN 的 `W_2`）的初始化再乘 `1/√(2L)`，让残差流的方差在初始化时与深度无关。

### μP

标准参数化（SP）下，模型变宽时：最优学习率会变，激活值的尺度也会变，小模型上搜到的超参不能直接用于大模型。

μP（Maximal Update Parametrization，Yang et al. Tensor Programs V）为每类参数（输入层、隐藏层、输出层）规定了随宽度缩放的初始化方差和学习率，比如隐藏层的 Adam 学习率按 `1/width` 缩放、输出 logits 乘 `1/width`。在 μP 下，训练动态在宽度变化时保持一致，**最优超参在不同宽度之间近似不变**。

实际用法叫 μTransfer：在一个窄的小模型上做完整的超参搜索，把结果直接用于宽的大模型。Cerebras-GPT、MiniCPM 等使用了这一方法。注意 μP 主要解决宽度方向的迁移，深度方向需要额外处理（如 depth-μP）。

## 正则 {#reg}

### 权重衰减与 dropout

- **权重衰减**：AdamW 的 0.1 是唯一普遍保留的正则项。它的作用不只是防过拟合，还和学习率共同决定了参数范数的平衡点，影响训练动态。
- **dropout**：大模型预训练**通常不用**（设为 0）。原因是预训练数据量远大于参数量，每个样本只过一遍，几乎不存在过拟合；dropout 反而降低训练效率。微调阶段数据少、重复多，有时会加回一点 dropout。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
AdamW（β2=0.95 防 v 反应慢导致尖峰，wd=0.1），每参数 16 字节；Muon 对矩阵更新正交化，样本效率约 2 倍。调度：warmup + cosine 到 10%，或 WSD（方便续训、衰减段退火）。batch 按 token 计、逐步增大；学习率缩放规则只在 critical batch 以下成立。残差输出层乘 1/√(2L)，μP 让超参随宽度可迁移。
</div>
