---
title: 训练目标与解码基础
dir: foundations
order: 7
node: 训练目标与解码基础
topics: [decoding]
cover: /images/learn/foundations/sampling.svg
lead: 训练时模型在每个位置预测下一个 token，推理时它要一个一个地自己写。这一篇讲交叉熵与 teacher forcing、困惑度与 bits-per-byte、几种其他预训练目标，以及 temperature、top-k、top-p、min-p、beam search 和重复惩罚。
goals:
  - 说清 teacher forcing 为什么能并行，以及 exposure bias 从哪来。
  - 在交叉熵、困惑度和 bits-per-byte 之间换算，知道跨 tokenizer 该比哪个。
  - 区分 MLM、span corruption、FIM、MTP 的输入与预测目标。
  - 说清每种解码参数改变了分布的哪一部分，以及 beam search 为什么不适合开放生成。
sections:
  - {t: "因果语言模型损失：逐 token 交叉熵，teacher forcing", id: loss}
  - {t: "困惑度 PPL = exp(平均 NLL)；与 bits-per-byte 的换算（跨 tokenizer 比较用 BPB）", id: ppl}
  - {t: "其他目标：MLM、span corruption、FIM（fill-in-the-middle，代码模型）、多 token 预测（MTP）", id: objectives}
  - {t: "解码策略：greedy、beam search、temperature、top-k、top-p、min-p、重复惩罚", id: decoding}
---

## 因果 LM 损失与 teacher forcing {#loss}

语言模型把一段文本的概率分解成逐 token 的条件概率：

$$p(x_1,\dots,x_T) = \prod_{t=1}^{T} p(x_t \mid x_{<t})$$

训练目标就是最大化它的对数，等价于最小化每个位置的交叉熵：

$$\mathcal L = -\frac1T\sum_{t=1}^{T}\log p_\theta(x_t\mid x_{<t})$$

实现上就是把输入右移一位当标签，在每个位置对词表做一次分类。

{% include learn-fig.html src="foundations/teacher-forcing" cap="<b>训练并行、推理串行。</b>训练时每个位置的输入都是真实前缀；推理时输入是模型自己之前的输出。" %}

**teacher forcing**：训练时每个位置的条件都是**真实的**前缀，不管模型自己在前面会预测成什么。配合因果 mask，一次前向就能算出整个序列所有位置的损失，这是 Transformer 训练高效的关键。

**exposure bias**：推理时没有真实前缀，模型以自己生成的内容为条件。一旦某一步采到了训练分布里少见的 token，后面的状态就进入了模型很少见过的区域，错误可能累积。缓解办法有：scheduled sampling（训练时以一定概率用模型自己的预测替代真实 token）、序列级训练（RLHF、on-policy 蒸馏都在模型自己生成的序列上训练，天然没有这个问题）。现在的大模型通过海量数据和后训练，这个问题已经不太突出，但概念仍然常考。

## 困惑度与 bits-per-byte {#ppl}

### 困惑度

$$\mathrm{PPL} = \exp\Big(-\frac1N\sum_{i=1}^{N}\log p(x_i\mid x_{<i})\Big) = \exp(\text{平均 NLL})$$

直观意思：模型平均下来“在多少个等概率选项里犹豫”。PPL = 10 相当于每一步都像在 10 个词里均匀猜。交叉熵损失 2.3（以 e 为底）就对应 PPL ≈ 10。

### 为什么不同 tokenizer 的 PPL 不能比

PPL 是**每 token** 的平均。tokenizer A 把一句话切成 10 个 token，B 切成 20 个，即使两个模型对这句话的总概率一样，B 的每 token 损失只有 A 的一半，PPL 看起来低很多。

### bits-per-byte

解决办法是换一个与切法无关的分母：原文的字节数。

$$\mathrm{BPB} = \frac{\text{总 NLL（以 nat 计）}}{\ln 2 \times \text{字节数}} = \frac{\text{平均 token 损失}\times N_{\text{token}}}{\ln 2\times N_{\text{byte}}}$$

总 NLL 是整段文本的负对数概率，不依赖切法；除以字节数就得到“平均每个字节需要多少比特来编码”。跨模型、跨 tokenizer 比较语言建模能力时用 BPB（或 bits-per-character）。这也说明了语言建模就是压缩：BPB 越低，模型作为压缩器越好。

## 其他训练目标 {#objectives}

{% include learn-fig.html src="foundations/objectives" cap="<b>五种目标的对比。</b>灰色是输入里可见的部分，紫色是要预测的部分。" %}

- **MLM（Masked LM，BERT）**：随机选 15% 的位置，其中 80% 换成 `[MASK]`、10% 换成随机词、10% 保持不变，模型双向看上下文后预测原词。不直接换成 `[MASK]` 的那 20% 是为了缓解训练和微调时输入分布不一致（微调时没有 `[MASK]`）。
- **Span corruption（T5）**：随机选连续片段（平均长度 3），每个片段替换成一个哨兵 token，解码器依次输出“哨兵 + 被删内容”。比 MLM 更省计算，因为目标序列很短。
- **FIM（Fill-in-the-middle）**：代码补全时光标在中间，上下文在两边。训练时把文档切成前缀、中间、后缀三段，重排成 `<PRE> 前缀 <SUF> 后缀 <MID> 中间`，仍然用普通的从左到右预测，模型就学会了“看到两边、补全中间”。OpenAI 的研究表明以 50% 左右的比例混入 FIM 数据，几乎不损害普通的从左到右能力。
- **多 token 预测（MTP）**：每个位置除了预测下一个 token，还预测再往后的 token。Meta 的版本用多个并行输出头；DeepSeek-V3 用串行的小模块，第 k 个模块以前一个模块的表示和第 k 个 token 的 embedding 为输入，保持因果链。MTP 让训练信号更密，推理时这些模块还能直接当投机解码的草稿模型。

## 解码策略 {#decoding}

模型每步给出一个词表上的分布，解码策略决定怎么从中选。

### greedy 与 beam search

- **greedy**：每步取概率最大的 token。确定、快，但容易重复、乏味。
- **beam search**：保留 `k` 条累积概率最高的候选序列，每步扩展后再保留前 `k`。在翻译、摘要这类“答案比较确定”的任务上效果好。

**为什么 beam search 不适合开放式生成？** Holtzman et al. (2019) 发现，人写的文本并不是概率最高的文本，人类文本的每 token 概率是有高有低的。beam search 追求整体最高概率，结果反而是泛泛、重复的句子（概率最高的往往是“I don't know. I don't know.”这种循环）。另外 beam search 偏好短序列（每多一个 token 概率就乘一个小于 1 的数），需要长度归一化。

### temperature

$$p_i = \frac{\exp(z_i/T)}{\sum_j \exp(z_j/T)}$$

{% include learn-fig.html src="foundations/temperature" cap="<b>同一组 logits，T 越小越尖、越大越平。</b>T → 0 退化为 greedy。" %}

T < 1 时概率高的更高，输出更保守；T > 1 时分布更平，更多样也更容易胡说。

**temperature = 0 输出一定确定吗？** 理论上 T → 0 就是 argmax，应该确定。但实际推理里常常不确定：GPU 上浮点加法不满足结合律，batch 大小变化会改变 kernel 的归约顺序，两个 logits 非常接近时，微小的数值差异就会改变 argmax。连续批处理让同一请求每次所在的 batch 都不同，所以同一个 prompt 两次结果可能不同。要严格可复现，需要 batch-invariant 的 kernel。

### top-k、top-p、min-p

{% include learn-fig.html src="foundations/sampling" cap="<b>三种截断。</b>top-k 固定个数；top-p 按累计概率；min-p 按“相对最大概率”的比例。" %}

- **top-k**：只保留概率最高的 k 个，重新归一化后采样。问题是 k 固定：分布很尖时 k = 50 会放进很多垃圾选项，分布很平时 k = 50 又可能太少。
- **top-p（nucleus）**：保留累计概率达到 p 的最小集合。分布尖时只留一两个，平时留很多，自适应。
- **min-p**：保留概率不低于 `p_min × p_max` 的 token。最大概率很高时（模型很确定）门槛也高，只留少数；最大概率低时门槛低，留得多。在高 temperature 下比 top-p 更稳，是近年开源社区的流行选择。

实现顺序一般是：logits 处理（重复惩罚等）→ temperature → top-k → top-p / min-p → 采样。

### 重复惩罚

CTRL 提出的 repetition penalty：对已经出现过的 token，logit 为正就除以 `θ`，为负就乘以 `θ`（`θ > 1`），降低它们再次出现的概率。OpenAI API 里的 presence penalty（出现过就减一个常数）和 frequency penalty（按出现次数减）是类似的思路。

问题：它不区分“该重复”和“不该重复”。代码里的变量名、对话里的人名、数学推导里的符号都需要反复出现，惩罚太重会让模型故意换说法甚至出错。所以惩罚系数一般设得很小（1.05–1.2），或者只作用于最近一个窗口。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
teacher forcing 让训练并行，代价是 exposure bias；PPL = exp(平均 NLL)，跨 tokenizer 用 BPB。T=0 也可能不确定，因为浮点归约顺序随 batch 变化。top-p / min-p 能随分布尖锐度自适应，top-k 不能。
</div>
