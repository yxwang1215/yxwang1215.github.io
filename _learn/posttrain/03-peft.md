---
title: 参数高效微调（PEFT）
dir: posttrain
order: 3
node: 参数高效微调（PEFT）
topics: [sft]
cover: /images/learn/posttrain/lora.svg
lead: 全参微调一个 7B 模型要上百 GB 显存，而大部分任务只需要很小的改动。PEFT 冻结主干、只训练少量新增参数。LoRA 是事实标准，这一篇把它的结构、初始化、缩放讲透，再过一遍变体和它与全参微调的取舍。
goals:
  - 画出 LoRA 结构，解释 A 随机、B 置零的初始化和 α/r 缩放，算出参数量。
  - 说清 QLoRA 的三个技术点，以及 DoRA、LoRA+、rsLoRA 各改了什么。
  - 比较 LoRA 和全参在知识注入、遗忘、显存和服务上的差异。
sections:
  - {t: "LoRA：低秩分解、初始化（A 随机、B 零）、缩放 `α/r`、作用模块（q/k/v/o/FFN）", id: lora}
  - {t: "LoRA 变体：QLoRA（NF4、双重量化、分页优化器）、DoRA（幅度+方向分解）、LoRA+（A/B 不同学习率）、rsLoRA", id: variants}
  - {t: "其他：Prefix/Prompt Tuning、P-Tuning v2、Adapter、IA³", id: others}
  - {t: "LoRA vs 全参：知识注入能力、遗忘、显存与速度、多 LoRA 服务", id: vsfull}
---

## LoRA {#lora}

{% include learn-fig.html src="posttrain/lora" cap="<b>LoRA 的结构。</b>原权重 W 冻结，旁路是两个小矩阵 A（降维）和 B（升维），输出相加。" %}

### 低秩分解

LoRA（Hu et al. 2021）的假设是：微调带来的权重变化 `ΔW` 是低秩的。于是不直接学 `ΔW ∈ R^{d×k}`，而是把它分解为两个小矩阵：

$$h = Wx + \Delta W x = Wx + \frac{\alpha}{r} B A x,\quad A\in\mathbb R^{r\times k},\ B\in\mathbb R^{d\times r},\ r \ll \min(d,k)$$

参数量从 `d·k` 降到 `r·(d+k)`。以 `d = k = 4096`、`r = 16` 为例：原矩阵 1677 万参数，LoRA 只有 13.1 万，约 0.8%。

### 初始化（A 随机、B 零）

- `A` 用 Kaiming/高斯随机初始化，`B` 初始化为 0；
- 于是训练开始时 `BA = 0`，模型的输出和原模型完全一样，微调从预训练的解出发。

为什么不能两个都是 0？如果 `A = B = 0`，`∂L/∂B = (∂L/∂h)·(Ax)ᵀ = 0`，`∂L/∂A = Bᵀ(…) = 0`，两个梯度都为 0，永远学不动。一个随机、一个为零，既保证初始输出不变，又能让 B 先获得梯度。

### 缩放 α/r

旁路输出乘以 `α/r`。它的作用是**解耦秩和学习率**：秩 r 变大时，`BA` 的输出幅度随 r 增长，乘上 `1/r` 后幅度大致不变，于是换 r 时不用重新调学习率。常见设置是 `α = 2r` 或 `α = 16/32` 固定。

### 作用模块

原论文只加在注意力的 `W_q` 和 `W_v` 上。后来的经验（QLoRA 论文等）表明**所有线性层都加**（q、k、v、o 加上 FFN 的 gate、up、down）效果最好，接近全参微调；只加注意力层时效果明显变差。

### 合并

训练完可以把 `W' = W + (α/r)·BA` 合并回原权重，推理时没有任何额外开销。也可以不合并，在服务时动态挂载不同的 LoRA。

## LoRA 变体 {#variants}

{% include learn-fig.html src="posttrain/qlora-mem" cap="<b>7B 模型微调的显存粗估。</b>全参 AdamW 每参数约 16 字节；LoRA 主干只存 BF16 权重；QLoRA 再把主干压到 4 bit。激活另算。" %}

### QLoRA（NF4、双重量化、分页优化器）

QLoRA（Dettmers et al. 2023）把冻结的主干量化成 4 bit，LoRA 分支仍然是 BF16，在单张 48GB 卡上就能微调 65B 模型。三个技术点：

1. **NF4（4-bit NormalFloat）**：预训练权重近似服从正态分布。NF4 的 16 个量化点取在标准正态分布的分位数上，每个量化区间里落入的权重数量相等，这在信息论意义下对正态分布最优。每 64 个权重一组，共享一个缩放系数（absmax）。
2. **双重量化**：每组 64 个权重一个 FP32 缩放系数，平均每参数多 0.5 bit。把这些缩放系数再以 256 个一组量化成 FP8，平均开销降到约 0.127 bit。
3. **分页优化器**：用 NVIDIA 统一内存，显存不够时自动把优化器状态换页到 CPU 内存，防止长序列造成的瞬时显存尖峰导致 OOM。

前向时把 NF4 权重反量化成 BF16 再做矩阵乘；梯度只流向 LoRA 参数。代价是反量化带来的额外计算，速度比 LoRA 慢一些。

### DoRA（幅度+方向分解）

DoRA 把权重分解成幅度和方向：`W = m · V/‖V‖`。幅度 `m` 是一个可训练的向量（每列一个数），方向 `V` 用 LoRA 更新。作者分析发现全参微调时幅度和方向的变化呈负相关，而 LoRA 两者同向变化；分开学之后 LoRA 的学习模式更接近全参。代价是训练稍慢、需要额外算列范数。

### LoRA+（A/B 不同学习率）

LoRA+ 从理论上分析指出，在宽度很大时 A 和 B 用相同的学习率是次优的，B 的学习率应该比 A 大得多。实践中设 `lr_B = λ · lr_A`，`λ` 取 16 左右，能加快收敛并略微提升效果。

### rsLoRA

rsLoRA 把缩放系数从 `α/r` 改成 `α/√r`。原因是用 `α/r` 时，r 很大的 LoRA 输出幅度被压得太小，梯度也随之变小，导致**大秩并不比小秩好**。改成 `α/√r` 后，提高秩能稳定地带来收益。

## 其他 PEFT 方法 {#others}

| 方法 | 训练什么 | 特点 |
|:---|:---|:---|
| Prompt Tuning | 输入前拼接的若干个“软 token”的 embedding | 参数最少；模型越大效果越接近全参，小模型上很差 |
| Prefix Tuning | 每一层注意力的 K、V 前拼接可学习的前缀向量 | 比 Prompt Tuning 能力强；训练不太稳定，常用 MLP 重参数化 |
| P-Tuning v2 | 每一层都加可学习的 prompt（本质是深层 Prefix Tuning） | 在小模型和序列标注任务上也能接近全参 |
| Adapter | 在每个子层后插入一个“降维 → 非线性 → 升维”的小瓶颈网络 | 效果稳定；推理时多了串行计算，增加延迟，不能合并 |
| IA³ | 学三个向量，逐元素缩放 K、V 和 FFN 的中间激活 | 参数极少（约 0.01%），可合并 |

LoRA 胜出的主要原因：可以合并回原权重，**推理零开销**；不占用上下文长度（Prompt/Prefix Tuning 要占）；效果最接近全参；实现简单，生态完善。

## LoRA vs 全参 {#vsfull}

{% include learn-fig.html src="posttrain/lora-vs-full" cap="<b>LoRA 学得少，也忘得少。</b>横轴：目标任务提升；纵轴：原有能力保留。" %}

**知识注入能力**：Biderman et al.（2024）“LoRA Learns Less and Forgets Less”比较了代码和数学上的持续预训练与大规模指令微调：LoRA 在目标领域上明显落后全参，差距在持续预训练（数十亿 token）场景下最大。原因是全参微调学到的 `ΔW` 秩很高（是 LoRA 常用秩的 10–100 倍），低秩假设在大量新知识面前不成立。

**遗忘**：同一篇论文发现 LoRA 对原有能力的遗忘更小，可以看作一种正则化。

**显存与速度**：LoRA 不存主干的梯度和优化器状态，显存大幅下降；但前向和反向的计算量几乎不变（反向仍需对主干激活求梯度），所以训练速度只略快于全参，主要好处是能用更少的卡。

**多 LoRA 服务**：一个基座加上成百上千个 LoRA 适配器，可以在同一组 GPU 上同时服务多个租户或任务。S-LoRA、Punica 把适配器放在统一的分页显存池里，用专门的 kernel（SGMV）对一个 batch 里挂着不同 LoRA 的请求一次性计算。详见[推理 · 批处理与调度]({{ '/interview/learn/inference/03-batching/' | relative_url }}#multilora)。

**怎么选**：

- 大量新知识（新领域、新语言）→ 全参；
- 格式、风格、特定任务适配 → LoRA；
- 显存非常紧张 → QLoRA；
- 一个基座服务很多任务 → 多 LoRA。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
LoRA：`h = Wx + (α/r)BAx`，A 随机、B 置零保证初始输出不变且能学动；`α/r` 让换秩不用调学习率；所有线性层都加效果最好；可合并、推理零开销。QLoRA = NF4 + 双重量化 + 分页优化器。DoRA 分幅度方向、LoRA+ 给 B 更大学习率、rsLoRA 用 `α/√r`。LoRA 学得少忘得少：注入大量新知识用全参，适配任务用 LoRA。
</div>
