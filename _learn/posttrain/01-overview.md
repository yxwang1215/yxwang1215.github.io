---
title: 后训练全景
dir: posttrain
order: 1
node: 后训练全景
topics: [sft, reasoning]
cover: /images/learn/posttrain/pipeline.svg
lead: 预训练给模型知识和语言能力，后训练决定它“怎么用这些能力”。这一篇先把整条流水线摊开：每个阶段解决什么问题、用什么数据、代表性的公开流程长什么样，后面各篇再逐段展开。
goals:
  - 按顺序说出后训练的各个阶段，以及每个阶段的输入、输出和目标。
  - 用一句话区分 SFT、偏好对齐和 RLVR 各自学到的东西。
  - 对比 InstructGPT、Llama 3、Tulu 3、DeepSeek-R1、Qwen3 的流程差异。
sections:
  - {t: "流程：基座 → (Mid-training) → SFT → 偏好对齐（RM+PPO / DPO）→ 推理 RL（RLVR）→ 安全与风格对齐", id: flow}
  - {t: "各阶段解决什么：SFT 学格式与能力激活；偏好对齐学“更好”；RL 学可验证任务上的策略", id: why}
  - {t: "代表性公开流程：InstructGPT、Llama 2/3、Tulu 3、DeepSeek-R1、Qwen3（思考/非思考融合）", id: recipes}
---

基座模型只会“续写”：给它一个问题，它可能接着出更多问题，也可能续写成一篇论坛帖子。后训练要做三件事：让它按对话格式回答（**能用**），让回答更符合人的偏好（**好用**），在数学、代码这类有标准答案的任务上把正确率推上去（**会做**）。

## 流程 {#flow}

{% include learn-fig.html src="posttrain/pipeline" cap="<b>典型的后训练流水线。</b>每一段的输入是上一段的模型；实际工程里 SFT 和偏好对齐会迭代多轮。" %}

| 阶段 | 输入数据 | 训练信号 | 产物 |
|:---|:---|:---|:---|
| Mid-training | 高质量长文本、代码、数学、合成推理数据 | 下一个 token 预测 | 更强的基座，能力往目标任务倾斜 |
| SFT | 指令–回答对、多轮对话、工具调用轨迹 | 只在回答上的交叉熵 | 会按模板对话的模型 |
| 偏好对齐 | 同一 prompt 的 chosen / rejected 回答对 | RM + PPO，或直接用 DPO | 回答更有帮助、更符合风格 |
| 推理 RL（RLVR） | 有可验证答案的题目 | 规则判分的奖励 + 策略梯度 | 长思维链、正确率更高 |
| 安全与风格 | 红队 prompt、拒答样本、风格偏好 | SFT / DPO / RL 混合 | 可上线的模型 |

几点说明：

- **Mid-training** 介于预训练和后训练之间，仍然是 next-token 损失，但数据换成高质量、和目标能力相关的语料，通常伴随学习率退火。它在[预训练 · 继续预训练与 mid-training]({{ '/interview/learn/pretrain/07-cpt-midtrain/' | relative_url }})里讲过。
- 顺序不是固定的。Llama 3 每一轮都是“拒绝采样 → SFT → DPO”，一共做了 6 轮；DeepSeek-R1 先做推理 RL，再做 SFT，再做全场景 RL。
- 阶段之间会互相造数据：RL 后的模型用来拒绝采样出新的 SFT 数据，新的 SFT 模型再做下一轮 RL。

## 各阶段解决什么 {#why}

一个常见的说法是 **“SFT 学格式，RL 学能力”**。更准确地说：

- **SFT：模仿。** 它用极大似然把模型拉向示范数据的分布。几万条高质量数据就足以让模型学会对话格式、语气和拒答边界（LIMA 用 1000 条就做出了可用的对话模型）。SFT 很难教会模型真正新的知识，强行灌输反而会增加幻觉，详见 [SFT 篇]({{ '/interview/learn/posttrain/02-sft/' | relative_url }}#issues)。
- **偏好对齐：比较。** 很多质量维度（有没有帮助、语气是否合适、是否啰嗦）写不出标准答案，但人能判断两个回答哪个更好。偏好对齐把这种“相对好坏”变成训练信号，学的是 SFT 学不到的细粒度偏好。
- **RLVR：试错。** 数学、代码这类任务的答案能被程序验证，于是模型可以自己采样、自己被判分，从成功和失败中学习。它学到的是**策略**：遇到难题时先试、再检查、错了换思路。这些行为很难靠人写示范教出来。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">一个判断标准</span>
训练信号来自哪里：SFT 的信号是“示范”（模型去模仿）；偏好对齐的信号是“比较”（人或 RM 说哪个更好）；RLVR 的信号是“验证”（程序说对不对）。信号越来越便宜、越来越可扩展，但适用的任务也越来越窄。
</div>

## 代表性公开流程 {#recipes}

{% include learn-fig.html src="posttrain/r1-pipeline" cap="<b>DeepSeek-R1 的流程</b>是目前被问得最多的一条，在 RLVR 篇里展开。" %}

| 流程 | 关键做法 | 面试里常问的点 |
|:---|:---|:---|
| InstructGPT（2022） | SFT → 训练 RM → PPO（带 KL 惩罚，混入预训练损失 PPO-ptx） | RLHF 三步的经典范式；1.3B 对齐后的模型在人评中胜过 175B GPT-3 |
| Llama 2（2023） | 两个 RM（有用性、安全性）；拒绝采样微调 + PPO；Ghost Attention 保持多轮 system 指令 | 为什么拆成两个 RM：有用和安全会互相拉扯 |
| Llama 3（2024） | 6 轮迭代：RM → 拒绝采样 → SFT → DPO；不用 PPO | 大规模下 DPO 更稳定、更省算力；每轮用最新模型采样 |
| Tulu 3（2024） | SFT → DPO（on-policy 偏好数据）→ RLVR | 全开源配方；第一个明确提出 RLVR 这个名字 |
| DeepSeek-R1（2025） | R1-Zero：基座直接 GRPO；R1：冷启动 SFT → 推理 RL → 拒绝采样 SFT → 全场景 RL；再蒸馏到小模型 | 纯 RL 能涌现长推理；小模型蒸馏比直接 RL 更好 |
| Qwen3（2025） | 长 CoT 冷启动 → 推理 RL → **思考模式融合** → 通用 RL；小模型用强到弱蒸馏 | 一个模型同时支持 `/think` 与 `/no_think`，思考预算可控 |

Qwen3 的“思考模式融合”值得单独说：在推理 RL 之后，用同时包含思考和非思考样本的数据做 SFT，让模型在 chat template 里看到开关标记时切换模式。这样一份权重既能快速回答简单问题，也能在难题上长思考，还能在思考到一定 token 数时被截断并直接给出答案。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
后训练 = SFT（学格式、激活能力）+ 偏好对齐（RM+PPO 或 DPO，学“更好”）+ RLVR（可验证奖励上的 RL，学推理策略）+ 安全对齐。工程上是多轮迭代，各阶段互相造数据。代表流程：InstructGPT 定范式，Llama 3 用迭代 DPO，R1 证明纯 RL 能涌现长推理，Qwen3 把思考与非思考融进一个模型。
</div>
