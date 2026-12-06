---
title: SFT 监督微调
dir: posttrain
order: 2
node: SFT
topics: [sft, sft-data]
cover: /images/learn/posttrain/sft-mask.svg
lead: SFT 的代码只比预训练多一个 loss mask，难的是数据：从哪来、怎么筛、怎么配比，以及模板、思考格式和工具调用格式怎么定。这一篇按“数据 → 格式 → 训练细节 → 常见问题”的顺序讲。
goals:
  - 说出 SFT 数据的四种来源、质量控制手段和合成方法（Self-Instruct、Evol-Instruct）。
  - 画出多轮对话的 chat template 和 loss mask，解释 packing 时的注意力隔离和损失平均方式。
  - 解释 SFT 为什么会带来遗忘和幻觉，以及对应的处理办法。
sections:
  - {t: "数据", id: data}
  - {t: "格式", id: format}
  - {t: "训练细节", id: training}
  - {t: "常见问题：能力遗忘、幻觉增加（学了模型不知道的知识）、重复输出、模板化", id: issues}
---

SFT（Supervised Fine-Tuning）在“指令 → 回答”数据上继续做 next-token 预测，只不过损失只算在回答部分。它的目标是让基座学会对话的**格式**，并把预训练里已经学到的能力**激活**出来。

## 数据 {#data}

### 来源

| 来源 | 做法 | 优点 | 缺点 |
|:---|:---|:---|:---|
| 人工标注 | 标注员按规范写 prompt 和回答 | 质量可控、能覆盖安全等特定需求 | 贵、慢，难写出长推理 |
| 开源指令集 | FLAN、ShareGPT、OpenHermes、Tulu 3 SFT mix 等 | 量大、免费 | 质量参差、许可证问题、可能被评测集污染 |
| 强模型蒸馏 | 用更强的模型（或 API）回答 prompt | 便宜、能产出长 CoT | 继承教师的错误和风格；受 API 条款限制 |
| 拒绝采样（RFT） | 让当前模型对每题采样多次，用验证器或 RM 留下好的 | 数据在模型自身分布上，对后续 RL 友好 | 只能挖出模型本来就会的东西 |

现在的主流做法是：**prompt 尽量来自真实用户和多样的种子任务，回答尽量由强模型生成再经过验证筛选**。

### 质量控制

- **去重**：精确去重 + MinHash 近似去重；同时对评测集做 n-gram 去污染。
- **难度分布**：太简单的题对模型没有信息量。常见做法是用当前模型采样多次，按通过率分桶，保留中高难度。
- **正确性校验**：数学题对答案、代码跑单测、事实性问题交叉验证；校验不了的用 LLM 判分 + 人工抽检。
- **风格一致**：多个来源的数据语气、格式、Markdown 用法不一致，模型会在风格之间跳。通常用一个强模型统一改写。
- **多样性**：按任务类型、领域、语言统计分布；对 prompt 做 embedding 聚类，从每个簇里均匀采样，避免某类任务过多。

LIMA 的结论是“质量远比数量重要”：1000 条精选数据就能对齐出一个可用的对话模型。但这个结论适用于“学会对话格式”；要提升数学、代码等能力，仍然需要大量高质量数据。

### 数据规模与配比

SFT 的数据通常在几万到几百万条之间。Llama 3 的 SFT 数据按类别统计：通用英文对话约一半，其余是代码、多语言、数学推理、长上下文和工具调用。配比的经验：

- 推理类数据（数学、代码、带 CoT）占比越高，推理指标越好，但通用对话可能变得啰嗦；
- 安全数据比例过高会导致过度拒答；
- 工具调用数据需要单独覆盖“该调用”和“不该调用”两类，否则模型会滥用工具。

配比一般靠小规模消融确定：固定总量，改变某一类的比例，看各项评测的变化。

### 合成方法

- **Self-Instruct**：给模型几条种子指令做 few-shot，让它生成新指令和回答；再用 ROUGE 相似度过滤掉和已有指令太像的。Alpaca 用这种方法从 175 条种子扩展出 5.2 万条。
- **Evol-Instruct**（WizardLM）：让模型对已有指令做“进化”：加约束、加深推理、具体化、增加输入复杂度（深度进化），或者生成同领域的新题（广度进化）。得到的数据难度更高。
- **种子任务扩展**：从一个任务列表或知识点列表出发，让模型针对每个点出题；Persona Hub 用 10 亿个虚拟人设来生成多样的 prompt。
- **回译**：Humpback 从网页文本反推可能的指令，把网页当作回答。

## 格式 {#format}

### chat template、角色 token、system prompt

每个模型都有自己的对话模板。以 ChatML（Qwen 等使用）为例：

```text
<|im_start|>system
你是一个乐于助人的助手。<|im_end|>
<|im_start|>user
1+1=?<|im_end|>
<|im_start|>assistant
2<|im_end|>
```

`<|im_start|>`、`<|im_end|>` 是新增的特殊 token，训练前就在词表里，SFT 时它们的 embedding 才真正学到含义。**推理时的模板必须和训练时完全一致**，多一个换行都可能让效果明显下降。Hugging Face 的 `apply_chat_template` 就是为了保证这一点。

system prompt 用来放身份、规则和工具描述。训练数据里应包含多种 system prompt，否则模型只会遵守训练时见过的那一种。

### 多轮对话拼接；只对 assistant 计算损失

{% include learn-fig.html src="posttrain/sft-mask" cap="<b>多轮 SFT 的 loss mask。</b>一条多轮对话拼成一条序列，一次前向；只有 assistant 的回答（包括结尾的 <code>&lt;|im_end|&gt;</code>）参与损失。" %}

多轮对话不拆成多条样本，而是整段拼接后一次前向：每一轮的 assistant 回答都能看到它之前的完整历史，计算量也最省。

只对 assistant 计算损失的原因：system 和 user 的内容不是模型要学会生成的东西。如果把 user 的问题也算进损失，模型会学着“替用户提问”，在推理时可能自己续写出下一轮的 user 消息。结尾的 `<|im_end|>` 要计入损失，否则模型学不会停止。

### 推理模型的思考格式

推理模型在回答前先输出一段思考：

```text
<|im_start|>assistant
<think>
设 x 为……验算一下……不对，换个方法……
</think>
答案是 42。<|im_end|>
```

要点：

- 思考段同样计入损失（它就是要学的东西）；
- 多轮对话中，**历史轮的思考内容通常会被删掉**，只保留最终回答，避免上下文被旧思考占满；训练数据要和这个推理时的行为一致；
- **思考/非思考切换**：Qwen3 在 user 消息里加 `/think` 或 `/no_think`，非思考模式下输出一个空的 `<think></think>` 再直接回答。训练数据里两种样本混合，模型学会看开关。

### 工具调用格式

工具通过 system prompt 里的 JSON schema 描述给模型。模型输出一个结构化调用，执行结果以 `tool` 角色返回：

```text
<|im_start|>assistant
<tool_call>{"name": "get_weather", "arguments": {"city": "北京"}}</tool_call><|im_end|>
<|im_start|>tool
{"temp": 3, "sky": "晴"}<|im_end|>
<|im_start|>assistant
北京现在 3°C，晴。<|im_end|>
```

tool 返回的内容**不计损失**（那是环境给的，不是模型要生成的）。数据中要包含参数错误后的重试、并行调用多个工具、以及不需要调用工具的情况。

## 训练细节 {#training}

### loss mask（ignore_index = −100）

实现上不需要单独的 mask 张量：把不想计损失的位置的 label 设为 `-100`，PyTorch 的 `cross_entropy` 默认 `ignore_index=-100`，这些位置既不贡献损失，也不计入平均的分母。

```python
labels = input_ids.clone()
labels[~is_assistant] = -100          # system / user / tool 段
loss = F.cross_entropy(logits[:, :-1].flatten(0, 1),
                       labels[:, 1:].flatten(), ignore_index=-100)
```

注意 logits 和 labels 要错开一位：位置 t 的 logits 预测位置 t+1 的 token。

### packing 与注意力隔离；按样本还是按 token 平均损失

SFT 样本长短差异很大，直接 padding 会浪费大量计算。**packing** 把多条样本首尾拼进一条定长序列。拼接后要做两件事：

1. **注意力隔离**：每个 token 只能看到同一条样本内的前文。实现上用 FlashAttention 的变长接口（`cu_seqlens` 记录每条样本的起止）或块对角 mask；
2. **位置编码重置**：每条样本的 position id 从 0 开始。

不做隔离的后果是前一条样本的内容会“泄漏”到后一条，相当于在训练数据里引入了不存在的上下文。

{% include learn-fig.html src="posttrain/loss-avg" cap="<b>两种损失平均方式。</b>按 token 平均时长回答主导梯度；按样本平均时每条样本权重相同，短样本里的每个 token 权重更大。" %}

- **按 token 平均**：一个 batch 里所有有效 token 的损失求和后除以有效 token 总数。长回答的权重大。
- **按样本平均**：先在每条样本内平均，再在样本间平均。每条样本权重相同。

两种都有人用，但要注意**梯度累积时的坑**：如果每个 micro-batch 先按自己的 token 数平均，再把多个 micro-batch 的损失平均，得到的结果既不是按 token 也不是按样本平均。正确的按 token 平均需要用整个全局 batch 的有效 token 总数做分母。Hugging Face Transformers 在 2024 年修过这个 bug。

### 学习率、epoch、warmup；过拟合信号

常见超参（全参微调）：

- 学习率：7B 左右用 `1e-5 ~ 2e-5`，更大的模型更小；cosine 衰减，warmup 占总步数的 3% 左右；
- epoch：2–3 个。数据量大时 1 个就够；
- batch：全局 batch 64–512 条样本。

过拟合信号：训练 loss 持续下降但验证 loss 回升；输出开始逐字复现训练样本；多 epoch 后对话评测分数下降。SFT 的验证 loss 和下游效果相关性一般，最终还是看生成评测。

### NEFTune 等技巧

**NEFTune** 在训练时给 embedding 加均匀噪声，幅度为 `α / √(L·d)`（L 是序列长度、d 是隐藏维度）。它像一种数据增强，能减少对训练集措辞的过拟合，在 AlpacaEval 上带来明显提升。推理时不加噪声。

## 常见问题 {#issues}

| 现象 | 原因 | 处理 |
|:---|:---|:---|
| **能力遗忘**：SFT 后通用知识、数学或代码指标下降 | 数据分布窄、学习率大、轮数多，参数被拉离预训练的解 | 混入通用数据和少量预训练数据；降学习率、减 epoch；LoRA；训练后做模型合并 |
| **幻觉增加** | 训练回答里包含模型不知道的知识，模型学到的是“遇到这类问题就编一个像样的答案” | 用模型自己能答对的数据（拒绝采样）；对模型不知道的问题，示范回答应是“不确定” |
| **重复输出** | 数据中有重复片段；模型没学好结束符；训练过拟合 | 数据去重、确认结束符计入损失；推理时加重复惩罚 |
| **模板化** | 回答都以同样的句式开头、同样的结构 | 增加回答风格的多样性；去掉高频模板句；偏好对齐阶段惩罚这种模式 |

关于幻觉，Gekhman et al.（2024）做了对照实验：SFT 数据中“模型预训练时不知道的知识”比例越高，模型在测试时的幻觉越多，而且这些新知识学得比已知知识慢得多。结论是 **SFT 适合激活和规范已有知识，不适合灌入新知识**；新知识应该在预训练或继续预训练阶段学。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
SFT = 只在 assistant 段算损失的 next-token 训练（label = −100 屏蔽其他段）。数据重质量：去重去污染、按通过率控难度、校验正确性、统一风格、保证多样性。packing 要做注意力隔离和位置重置；梯度累积时损失分母要用全局 token 数。SFT 学格式、激活能力，不适合灌新知识，否则幻觉增加；遗忘用混通用数据、降学习率、LoRA、模型合并缓解。
</div>
