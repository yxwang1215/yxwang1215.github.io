---
title: 多 token 预测与其他目标
dir: pretrain
order: 8
node: 多 token 预测与其他目标
topics: [midtrain]
cover: /images/learn/pretrain/mtp.svg
lead: next-token 预测是绝对主流，但它不是唯一的选择。多 token 预测让训练信号更密、还能加速推理；FIM 让代码模型学会补全中间；UL2 把几种去噪目标混在一起。这一篇讲它们各自怎么构造数据、为什么有效。
goals:
  - 比较 Meta 并行多头 MTP 与 DeepSeek-V3 顺序 MTP 的结构，说出 MTP 的三个作用。
  - 写出 FIM 的数据变换，解释为什么 50% 的 FIM 比例几乎不伤从左到右的能力。
  - 说出 UL2 混合了哪几种去噪目标。
sections:
  - {t: "MTP（多 token 预测）", id: mtp}
  - {t: "FIM（Fill-in-the-Middle）", id: fim}
  - {t: "UL2：混合多种去噪目标（短 span、长 span、前缀 LM）", id: ul2}
---

## MTP（多 token 预测） {#mtp}

### Gloeckle 等：并行输出头

Meta 的 Gloeckle et al. (2024) 在共享的 Transformer 主干之上放 n 个独立的输出头，第 k 个头预测位置 `t + k` 的 token。损失是 n 个头的交叉熵之和：

$$\mathcal L = -\sum_{t}\sum_{k=1}^{n}\log p_\theta^{(k)}(x_{t+k}\mid x_{\le t})$$

他们发现，在代码任务上，n = 4 的模型在大规模（13B）下 HumanEval、MBPP 有明显提升，而且模型越大收益越明显；推理时用额外的头做自投机解码，速度可以提高到约 3 倍。为了节省显存，各个头的前向和反向是依次计算的，不同时保留 n 份 logits。

### DeepSeek-V3：顺序 MTP 模块

DeepSeek-V3 的设计不同：预测是**串行**的，保持完整的因果链。

{% include learn-fig.html src="pretrain/mtp" cap="<b>DeepSeek-V3 的 MTP。</b>第 k 个模块拿上一级的表示 h 和第 i+k 个 token 的 embedding，经过一个投影和一个 Transformer block 预测第 i+k+1 个 token。" %}

- 第 k 个 MTP 模块的输入是：上一级（主模型或第 k−1 个模块）在位置 i 的输出表示，与位置 `i + k` 的 token embedding 拼接后投影；
- 经过一个 Transformer block，用输出头预测位置 `i + k + 1` 的 token；
- **embedding 层和输出头与主模型共享**，每个模块只增加一个投影矩阵和一个 block 的参数。

V3 只用了 1 个 MTP 模块（预测第 2 个 token），MTP 损失的权重在训练前期为 0.3、后期为 0.1。推理时可以直接丢掉 MTP 模块，主模型照常工作。

### 作用

1. **更密的训练信号**：每个位置不止学“下一个”，还学“下下个”，相当于对每个位置要求更远的预测，数据利用率更高。
2. **促进“规划”**：要预测后面第 2、3 个 token，表示里就必须包含对后续内容的预判，而不只是局部的接续。Gloeckle et al. 认为这有助于模型学习那些对后续生成影响大的“关键决策点”。
3. **推理加速**：MTP 模块天然就是一个草稿模型，用它做投机解码。DeepSeek-V3 报告第二个 token 的接受率在 85%–90%，解码速度约提升 1.8 倍。

## FIM（Fill-in-the-Middle） {#fim}

### 数据变换

代码编辑器里，光标常常在文件中间：上面有代码，下面也有代码，需要补全中间。从左到右的模型只能看到上面。FIM（Bavarian et al. 2022）用一个简单的数据变换解决这个问题：

1. 随机选两个切点，把文档切成前缀、中缀、后缀三段；
2. 重排为：

```text
<PRE> 前缀 <SUF> 后缀 <MID> 中缀 <EOT>
```

3. 仍然用普通的从左到右 next-token 损失训练。

模型在 `<MID>` 之后开始生成中缀时，已经“看到”了前缀和后缀，于是学会了根据两边的上下文补全中间。这种格式叫 PSM（prefix-suffix-middle）；另一种 SPM 格式把后缀放在最前面，对 KV cache 更友好（用户在前缀末尾继续输入时，后缀部分的缓存不用重算）。

### 比例与“FIM-for-free”

FIM 是代码补全模型的必备能力（StarCoder、DeepSeek-Coder、Qwen-Coder 都用了）。Bavarian et al. 发现一个重要性质：以 **50% 的比例**对训练文档做 FIM 变换，模型的从左到右能力**几乎不受影响**，他们称之为 “FIM-for-free”。原因是 FIM 文档的中缀部分本身仍然是从左到右生成的，而且另外 50% 的数据保持原样。切点最好在字符级随机选，这样模型也能学会补全半个词、半行代码。

## UL2：混合多种去噪目标 {#ul2}

Google 的 UL2（Tay et al. 2022）认为不同的预训练目标各有所长，于是把它们混在一起，称为 Mixture-of-Denoisers：

- **R-denoiser（常规）**：T5 式的短 span 去噪，span 短（平均 3 个 token）、遮盖率低（15%），偏重知识的获取。
- **X-denoiser（极端）**：span 很长或遮盖率很高（如 50%），迫使模型根据很少的上下文生成很长的内容。
- **S-denoiser（序列）**：前缀 LM，给定前缀生成后续全部内容，最接近语言建模。

每条训练数据前面加一个模式 token（`[R]`、`[X]`、`[S]`）告诉模型当前是哪种任务，下游使用时也可以通过这个 token 切换模式。UL2 的 20B 模型在多种任务上超过了同规模的 T5 和 GPT 式模型。后来 Google 用 UL2 目标对 PaLM 继续训练（U-PaLM），只用约 0.1% 的额外算力就带来了提升。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
MTP：Meta 用并行多头，DeepSeek-V3 用共享 embedding/输出头的串行模块保持因果链；作用是训练信号更密、促进规划、可做投机解码（V3 接受率 85%–90%）。FIM：切成前缀/后缀/中缀重排为 PSM，用普通 LM 损失训练，50% 比例几乎不伤左到右能力。UL2：短 span、长 span/高遮盖率、前缀 LM 三种去噪混合。
</div>
