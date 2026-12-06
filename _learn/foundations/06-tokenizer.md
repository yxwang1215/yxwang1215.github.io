---
title: Embedding、Tokenizer 与输出层
dir: foundations
order: 6
node: Embedding、Tokenizer 与输出层
topics: [tokenizer]
cover: /images/learn/foundations/bpe.svg
lead: 模型看到的不是字，而是 tokenizer 切出来的编号。切法决定了序列多长、中文吃不吃亏、算术题为什么会错。这一篇讲三种分词算法、词表怎么设计，以及大词表输出层的计算问题。
goals:
  - 手推 BPE 的训练过程，说清 WordPiece 与 Unigram 的不同。
  - 讨论词表大小的权衡、中文扩词表的做法、新 token 怎么初始化。
  - 理解 tied embedding、大词表 softmax 的显存问题和 logit soft-capping。
sections:
  - {t: "分词算法", id: algos}
  - {t: "词表设计", id: vocab}
  - {t: "输出层", id: head}
---

## 分词算法 {#algos}

按字符切，序列太长；按词切，词表无限大、总有没见过的词。子词（subword）分词是折中：高频词整体保留，低频词拆成片段。

### BPE / Byte-level BPE

BPE（Byte Pair Encoding）的训练过程：

1. 把语料拆成字符（或字节），初始词表就是所有字符；
2. 统计所有相邻 token 对的出现次数；
3. 把**最高频**的一对合并成新 token，加入词表，记下这条合并规则；
4. 重复 2–3，直到词表达到目标大小。

{% include learn-fig.html src="foundations/bpe" cap="<b>BPE 的前四轮合并。</b>es、est、lo、low 依次被合并；每条规则按学到的顺序存下来。" %}

编码新文本时，把它拆成字符，再**按学到的顺序**依次应用合并规则。

**Byte-level BPE**（GPT-2 首创）从 256 个字节而不是 Unicode 字符起步。任何字符串都能表示成字节序列，所以永远不会有未登录词（OOV），emoji、生僻字、乱码都能编码。代价是一个汉字在 UTF-8 里占 3 个字节，如果词表里没有学到这个汉字的合并，就会被切成 3 个 token。GPT 系列、Llama 3、Qwen 都用 byte-level BPE。

### WordPiece

BERT 用的 WordPiece 和 BPE 流程几乎一样，区别在合并标准：不选频次最高的对，而选让语言模型似然**增益最大**的对，近似等价于选 `count(ab) / (count(a)·count(b))` 最大的。它倾向于合并“单独出现少、总是一起出现”的组合。词中片段以 `##` 开头标记，如 `play ##ing`。

### Unigram LM

SentencePiece 里的 Unigram 方向相反：**从一个很大的候选词表开始做减法**。假设每个 token 独立出现，用 EM 算法估计每个 token 的概率；然后计算删掉每个 token 会让整体似然下降多少，删掉下降最少的那 10%–20%，反复直到目标大小。

Unigram 的一个独特能力是**子词正则化**：同一个词有多种切法，按概率采样不同的切法作训练数据增强。T5、早期 Llama（SentencePiece 的 BPE 模式）用 SentencePiece 工具链。

### 预分词正则

在 BPE 之前，通常先用正则把文本切成“词块”，合并不会跨越块的边界。GPT-4 的 `cl100k` 正则大致做了这些事：

- 英文缩写（`'s`、`'re`）单独切出；
- 字母串、空白、标点分开；
- **数字最多 3 位一组**（Llama 3 沿用），有的模型（Llama 1/2、Qwen）把数字**逐位切开**。

数字的切法直接影响算术能力：如果 `1234` 被切成 `12` + `34`，而 `1235` 被切成 `123` + `5`，模型很难学到统一的进位规则。逐位或固定位数分组让数字的表示更一致。

## 词表设计 {#vocab}

### 大小权衡

| 词表更大 | 词表更小 |
|:---|:---|
| 同样文本 token 更少，序列更短，推理更快，有效上下文更长 | 序列更长 |
| 多语言压缩率好 | 小语种被切得很碎 |
| embedding 和 LM Head 参数多（`V × d` 各一份） | 参数少 |
| 低频 token 训练次数少，表示学不好 | 每个 token 见得多 |
| 输出 softmax 计算和显存更大 | 计算小 |

趋势是越来越大：Llama 2 是 32K，Llama 3 是 128K，Qwen 约 151K，Gemma 是 256K。对小模型来说词表参数占比很高（Gemma 2B 中 embedding 约占五分之一），这也是小模型常用 tied embedding 的原因。

### 多语言与中文扩词表

用英文为主的 tokenizer 处理中文，一个汉字常被切成 2–3 个字节 token，同样内容的序列长 2–3 倍，推理慢、上下文浪费。中文社区早期的做法（Chinese-LLaMA）是**扩词表**：在中文语料上训练一个新的 SentencePiece 模型，把新 token 并入原词表，再继续预训练让模型学会新 token。

**新 token 的 embedding 怎么初始化？** 随机初始化会让模型一开始对这些 token 完全陌生、且可能产生大梯度。常见做法：

- 用该新 token 在**旧 tokenizer 下切出的子 token 的 embedding 均值**初始化；
- 或者用全体 embedding 的均值，再加一点噪声；
- 继续预训练初期可以先冻结旧参数、只训练新 embedding，稳定后再全量训练。

### 特殊 token

- **BOS / EOS / PAD**：序列开始、结束、填充。EOS 尤其重要，模型靠生成它来停止。
- **chat template 角色 token**：如 `<|im_start|>system`、`<|im_start|>assistant`，用于区分对话里的角色。SFT 时只对 assistant 段计算损失。
- **工具调用 token**：如 `<tool_call>`、`</tool_call>`，让模型能以结构化格式调用工具，推理框架据此解析。

特殊 token 不应该能被用户输入的普通文本“拼出来”，否则可以伪造角色、做提示注入。所以 tokenizer 默认不会把用户文本里的 `<|im_start|>` 字符串编码成特殊 token。

## 输出层 {#head}

### tied embedding

输入 embedding 矩阵 `E`（`V × d`）把 token 编号变成向量，输出层 LM Head（`d × V`）把向量变回词表上的 logits。tied embedding 让二者共享：`logits = h · Eᵀ`。

好处是省 `V × d` 个参数，对小模型显著（0.5B 模型、15 万词表、`d = 896` 时，一份 embedding 就有 1.3 亿参数）。坏处是输入和输出的语义要求不完全一样，大模型通常不共享。GPT-2、Gemma、Qwen 的小尺寸模型共享，Llama 系列不共享。

### 大词表 softmax 的计算与显存

训练时每个位置都要算完整的 `V` 维 logits。以 batch 中 8K token、`V = 151936` 为例：logits 张量有 12 亿个元素，FP32 就是约 5 GB，再加上 softmax 的中间结果和梯度，显存会翻几倍。小模型训练时，这一层常常是**显存峰值**所在。

解决办法：

- **分块计算 logits**：沿序列维把 hidden 切成几块，每块算 logits、算损失、立即释放，反向时重算。
- **fused cross-entropy**：把“matmul → softmax → 取目标 token 的 log 概率”融成一个 kernel，从不完整地物化 logits（Liger Kernel、Apple 的 Cut Cross-Entropy）。CCE 报告能把这部分显存从 GB 级降到 MB 级。

### logit soft-capping

Gemma 2 在注意力 logits 和最终输出 logits 上都加了软截断：

$$z \leftarrow c\cdot\tanh(z / c)$$

{% include learn-fig.html src="foundations/logit-softcap" cap="<b>soft-capping 曲线。</b>小 logits 几乎原样通过，大 logits 被平滑压到 ±c。" %}

小 logits 几乎不变，大 logits 被压到 `±c` 以内（Gemma 2 注意力用 50，输出用 30）。它的作用和 QK-Norm、z-loss 类似：防止 logits 失控增长导致训练不稳定。缺点是 tanh 不在标准 FlashAttention 的实现里，需要专门支持。Gemma 3 换回了 QK-Norm。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
BPE 合并最高频对，WordPiece 合并似然增益最大的对，Unigram 从大词表按似然剪枝；byte-level 无 OOV。词表大 = 序列短但参数多、低频 token 学不好。大词表输出层是训练显存峰值，用分块或 fused CE 解决。
</div>
