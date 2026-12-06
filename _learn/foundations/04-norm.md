---
title: 归一化与残差
dir: foundations
order: 4
node: 归一化与残差
topics: [blocks]
cover: /images/learn/foundations/norm-positions.svg
lead: 归一化的公式只有一行，放在哪儿却决定了模型能堆多深、训练会不会炸。这一篇讲 LayerNorm 到 RMSNorm、Norm 的四种位置、QK-Norm，以及大模型为什么去掉 bias。
goals:
  - 写出 LayerNorm 和 RMSNorm，说清 RMSNorm 省了什么、为什么效果不掉。
  - 比较 Post-Norm、Pre-Norm、Sandwich-Norm、DeepNorm 的稳定性与代价。
  - 解释 QK-Norm 和去 bias 对训练稳定性的作用。
sections:
  - {t: "LayerNorm：减均值、除标准差、仿射参数", id: layernorm}
  - {t: "RMSNorm：只除均方根；更快、无 bias", id: rmsnorm}
  - {t: "位置：Post-Norm / Pre-Norm / Sandwich-Norm / DeepNorm（残差缩放 α + 初始化缩放 β）", id: placement}
  - {t: "QK-Norm：对 q、k 归一化，抑制 attention logits 增长", id: qknorm}
  - {t: "为什么大模型去掉 bias：稳定性、对效果影响小", id: nobias}
---

深网络的老问题是：每层的输出分布会随训练漂移，层数一多，激活值要么爆炸、要么消失。归一化把每个 token 的隐藏向量拉回一个固定尺度，残差连接给梯度一条直达的路。两者合起来，才让上百层的 Transformer 能训。

## LayerNorm {#layernorm}

对单个 token 的 `d` 维向量 `x`，LayerNorm 做三步：

$$\mu = \frac1d\sum_i x_i,\quad \sigma^2 = \frac1d\sum_i (x_i-\mu)^2,\quad y = \frac{x-\mu}{\sqrt{\sigma^2+\epsilon}}\odot g + b$$

- **减均值**：把向量平移到以 0 为中心；
- **除标准差**：把尺度统一到 1；
- **仿射参数** `g`（增益）和 `b`（偏置）：让模型自己决定要不要恢复某些维度的尺度和偏移。

和 BatchNorm 的区别：BatchNorm 在 batch 维度上统计，依赖 batch 大小，推理时要用滑动平均；LayerNorm 只在单个样本的特征维上统计，与 batch 无关，变长序列和自回归推理都没问题。这是 NLP 用 LayerNorm 的根本原因。

## RMSNorm {#rmsnorm}

RMSNorm（Zhang & Sennrich 2019）只保留“除以尺度”这一步：

$$y = \frac{x}{\sqrt{\frac1d\sum_i x_i^2+\epsilon}}\odot g$$

不减均值，没有偏置 `b`。

**为什么效果不掉？** 作者的消融发现，LayerNorm 的收益主要来自**尺度不变性**（重新缩放），而不是平移不变性（中心化）。去掉中心化后效果相当，但：

- 少算一次均值、少一次减法，归一化本身快 10%–50%（在大模型里这是一个不小的 kernel 开销）；
- 少一组参数，没有 bias。

Llama 之后几乎所有开源模型都用 RMSNorm。

## Norm 的位置 {#placement}

{% include learn-fig.html src="foundations/norm-positions" cap="<b>Post-Norm 的 Norm 在主干上，Pre-Norm 的 Norm 在支路上。</b>这一个位置差异决定了梯度能不能无衰减地回到底层。" %}

### Post-Norm

原始 Transformer：`x ← Norm(x + F(x))`。每一层的输出都被归一化，主干信号每过一层都要穿过一个 Norm。

问题出在反向传播：梯度从顶层传到底层，要连乘每一层 Norm 的雅可比。Xiong et al. (2020) 证明 Post-Norm 在初始化时，靠近输出的层梯度很大，需要**学习率 warmup** 才能训稳，层数一多（几十层以上）就很难训。

优点是：如果训稳了，Post-Norm 的最终效果往往略好，因为每层都在真正改变主干表示。

### Pre-Norm

GPT-2 之后的主流：`x ← x + F(Norm(x))`。Norm 只在子层的输入上，主干是一条**恒等路径**，梯度可以无衰减地从顶层直达底层。深层模型训练稳定，对 warmup 也不那么敏感。

代价是一个被讨论很多的现象：残差主干的范数随层数增长，后面的层每次只加一小点增量，相对贡献越来越小，**有效深度被削弱**。有些研究发现 Pre-Norm 模型的后几层可以剪掉而损失很小。工程上大家普遍接受这个代价，换取稳定性。

### Sandwich-Norm

在 Pre-Norm 的基础上，子层输出加回主干之前再过一次 Norm：`x ← x + Norm(F(Norm(x)))`。它限制了每层写回主干的增量大小，防止某些层输出过大。CogView 首先用于稳定图像生成训练，Gemma 2/3 也采用了前后各一个 Norm 的结构。

### DeepNorm

微软为训练 1000 层 Transformer 设计。它回到 Post-Norm（保留效果优势），但做了两件事：

- **残差缩放 α**：`x ← Norm(α·x + F(x))`，`α > 1`，放大主干，让每层的更新相对变小；
- **初始化缩放 β**：子层的部分权重初始化时乘 `β < 1`。

α 和 β 按层数给出闭式（例如 decoder-only 时 `α = (2N)^{1/4}`，`β = (8N)^{−1/4}`），理论上把每层的模型更新量限制在常数范围内。

## QK-Norm {#qknorm}

训练大模型时常见的一种发散：**注意力 logits 持续增长**。q、k 的范数越来越大，`q·k` 越来越大，softmax 越来越尖（注意力熵坍缩），最后 loss 突然跳升。

QK-Norm 在计算点积之前，对每个头的 q 和 k 各做一次 RMSNorm（或 LayerNorm）。这样 `q·k` 被限制在 `‖g_q‖·‖g_k‖` 的范围内，logits 不会失控。ViT-22B、OLMo 2、Qwen3、Gemma 3 都用了它。它常和 z-loss、logit soft-capping 一起出现在“训练稳定性”的讨论里（见预训练篇）。

## 去掉 bias {#nobias}

从 PaLM、Llama 开始，线性层和 Norm 基本都去掉了 bias。原因：

1. **稳定性**：PaLM 报告去掉 bias 后大模型训练更稳定，loss spike 更少。bias 不受权重衰减或归一化约束，容易在训练中缓慢漂移。
2. **效果影响很小**：在大维度下，bias 能表达的偏移可以被其他参数吸收，消融实验几乎看不出差别。
3. **简单**：少一组参数和一次加法，张量并行切分时也少一些边界情况。

例外也有：Qwen2/2.5 在 QKV 投影上保留了 bias（据报告有助于长度外推），Qwen3 又把它去掉、改用 QK-Norm。面试时能说出这个演变会是加分项。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
RMSNorm = 只做尺度归一化，更快、效果相当；Pre-Norm 给主干留恒等路径所以稳，代价是有效深度变浅；QK-Norm 防 attention logits 增长；去 bias 是为了稳定，效果几乎无损。
</div>
