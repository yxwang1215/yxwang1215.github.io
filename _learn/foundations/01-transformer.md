---
title: Transformer 整体结构
dir: foundations
order: 1
node: Transformer 整体结构
topics: [blocks, arch-compare]
cover: /images/learn/foundations/block-flow.svg
lead: 先看全局：三种架构的区别其实就是三种注意力 mask；一个 decoder block 是“读残差流、算增量、写回去”；参数和算力可以用几条一行公式估到量级。
goals:
  - 说清 Encoder-only、Decoder-only、Encoder-Decoder 与 Prefix LM 的差别，以及 decoder-only 为什么成为主流。
  - 画出一个 Pre-Norm decoder block 的数据流，并用“残差流”的视角解释它。
  - 不查资料估算一个模型的参数量、每 token 前向 FLOPs 和训练总算力。
sections:
  - {t: "Encoder-only / Decoder-only / Encoder-Decoder", id: families}
  - {t: "一个 Block 的数据流", id: block}
  - {t: "参数量与计算量", id: params}
---

Transformer 从 2017 年到现在，宏观结构几乎没变：一摞相同的 block，每个 block 里一个注意力、一个前馈网络，外面套残差和归一化。变化都在细节里。这一篇先建立全局图景，后面几篇再逐个拆开注意力、位置编码、归一化、FFN 和 tokenizer。

## Encoder-only / Decoder-only / Encoder-Decoder {#families}

三种架构最本质的区别，是**注意力 mask 允许每个 token 看到谁**。

{% include learn-fig.html src="foundations/arch-families" cap="<b>三种架构 = 三种 mask。</b>Encoder 全可见；Decoder 下三角；Prefix LM 在前缀内部双向、生成部分因果。" %}

### BERT、T5、GPT 各自在学什么

- **Encoder-only（BERT）**：每个 token 都能看到整句话，适合“理解”类任务（分类、抽取、检索向量）。训练目标是 MLM：随机遮住 15% 的 token 让模型补。它天生不能逐字生成，因为生成时右边的词还不存在。
- **Encoder-Decoder（T5）**：编码器双向读输入，解码器因果地生成输出，并通过 cross-attention 读编码器结果。T5 的预训练目标是 span corruption：把若干连续片段换成哨兵 `<X>`、`<Y>`，让解码器按顺序吐出被删的片段。翻译、摘要这类“输入 → 输出”结构清晰的任务很合适。
- **Decoder-only（GPT）**：只有因果 mask，目标就是“预测下一个 token”。所有任务都被写成“给前缀、续写后文”。

### Decoder-only 为什么赢了

面试里这个问题几乎必问，可以从四个角度答：

1. **训练目标统一。** 下一 token 预测对任意文本都成立，不需要设计遮盖策略，也不需要成对数据。每个位置都贡献损失，数据利用率比 MLM（只有 15% 位置有损失）高。
2. **KV cache 友好。** 因果 mask 保证历史 token 的表示不会因为新 token 到来而改变，于是推理时可以把历史的 K、V 存下来复用，每步只算一个新 token。双向模型做不到这点。
3. **涌现出 in-context learning。** GPT-3 证明了规模足够大时，纯续写模型能从 prompt 中的几个例子学会任务，这让“一个模型做所有事”成为可能。
4. **工程生态。** 训练、推理框架和优化（FlashAttention 的因果分支、PagedAttention、投机解码）都围绕 decoder-only 打磨，路径依赖越来越强。

还有一个理论上的说法：双向注意力矩阵容易退化成低秩，而因果 mask 的下三角矩阵只要对角线非零就是满秩的，表达能力不受这个限制。这个观点可以作为加分项提一下，但不要当成主因。

### Prefix LM：折中方案

Prefix LM（GLM、UniLM）让前缀部分双向互看、生成部分因果。它想兼得“理解输入”和“生成输出”。现在的对话模型实际上没用这种 mask，但这个思路仍然出现在一些多模态模型里，例如图像 token 之间用双向注意力。

## 一个 Block 的数据流 {#block}

### 从 embedding 到 logits

一次前向的完整路径是：

```text
token ids ──► Embedding（+ 位置信息）
          ──► N × [ Norm → Attention → 残差相加 → Norm → FFN → 残差相加 ]
          ──► Final Norm ──► LM Head（d → V）──► logits
```

现代模型（Llama 之后）的位置信息不再加在 embedding 上，而是在每层注意力里用 RoPE 旋转 q、k，所以第一步只剩查表。

{% include learn-fig.html src="foundations/block-flow" cap="<b>Pre-Norm block。</b>紫色竖条是残差流；两个子层各自“读”一份归一化后的主干、计算，再把结果加回去。" %}

### 残差流（residual stream）视角

把每层写成 `x ← x + f(Norm(x))`，就会发现主干 `x` 从来没有被“替换”，只被“累加”。Anthropic 的可解释性工作把它叫作残差流：

- 主干像一条总线，每个注意力头、每个 FFN 都从总线上读一点信息，算完再把增量写回去。
- 注意力负责**在 token 之间搬运信息**（把别的位置的内容写到当前位置）；FFN 负责**在单个位置上做变换**，比如查知识、做非线性组合。
- 因为只有加法，最后一层的梯度能沿主干直接流到第一层，这是深网络能训起来的关键。

这个视角在面试里很好用：讲 Pre-Norm 为什么稳、为什么可以剪掉某些层、为什么 logit lens（用中间层的残差直接接 LM Head 看预测）有意义，都能从这里出发。

## 参数量与计算量 {#params}

估算题是面试高频，背几条公式就够。记号：隐藏维 `d`，层数 `L`，词表 `V`，注意力头数 `h`，KV 头数 `h_kv`，每头维度 `d_h = d / h`。

### 每层参数

**注意力**：Q、K、V、O 四个投影。

- MHA：四个都是 `d × d`，共 `4d²`。
- GQA：Q 和 O 仍是 `d × d`，K、V 只有 `h_kv` 个头，各是 `d × (h_kv·d_h)`，记 `d_kv = h_kv·d_h`，合计 `2d² + 2d·d_kv`。

**FFN**：

- 经典两矩阵、中间维 `4d`：`2 × d × 4d = 8d²`。
- SwiGLU 三矩阵：`3·d·d_ff`。取 `d_ff = 8d/3` 时也正好是 `8d²`。

### 总参数

把一层的注意力和 FFN 加起来是 `4d² + 8d² = 12d²`，所以：

$$N \approx 12\,L\,d^2 + V d\ (\times 2\ \text{若输入输出不共享})$$

Norm 层的参数是 `O(d)`，可以忽略。

{% include learn-fig.html src="foundations/param-split" cap="<b>Llama-2-7B 的参数账。</b>FFN 占近三分之二；压 FFN 省参数，压注意力省 KV cache。" %}

### 每 token 前向 FLOPs

一次矩阵乘 `[1 × k] · [k × m]` 需要 `2km` 次浮点运算（乘和加各一次）。每个参数在前向里恰好参与一次乘加，所以：

- 参数部分：**`2N` FLOPs / token**。
- 注意力分数部分：每层要和上下文里 `s` 个 token 各算一次 `q·k` 和一次加权求和 `p·v`，每次 `2d`，共 `2·L·s·d`（因果平均可再除以 2）。上下文很长时这一项会超过参数部分。

### 训练 FLOPs

反向传播的计算量大约是前向的两倍（要对激活和权重各算一次梯度），所以每 token 训练是 `6N`：

$$C \approx 6\,N\,D$$

`D` 是训练 token 数。用它就能估 GPU·天：70B 模型训 15T token，`C ≈ 6.3×10²⁴`；H100 BF16 稠密峰值约 989 TFLOPS，按 40% MFU 算，需要约 1.6×10¹⁰ GPU·秒，也就是 4000 张卡跑 45 天左右。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
参数 `12Ld² + Vd`；前向 `2N`/token；训练 `6ND`。给数字前先写公式和假设（MFU、是否共享 embedding、是否 GQA），量级对就行。
</div>
