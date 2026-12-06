---
title: 奖励模型
dir: posttrain
order: 4
node: 奖励模型
topics: [rlhf, rm-adv]
cover: /images/learn/posttrain/orm-prm.svg
lead: 奖励模型把“人更喜欢哪个回答”压缩成一个可以反复调用的打分函数，RL 的上限很大程度上由它决定。这一篇讲 RM 的损失、结构、数据，ORM 与 PRM，生成式 RM，以及它最大的问题：会被策略钻空子。
goals:
  - 写出 Bradley–Terry 损失，并解释为什么奖励只有差值有意义。
  - 说清 ORM 与 PRM 的区别，以及 PRM 数据的两种构造方式。
  - 说出 RM 的长度偏差、过优化和分布外问题，以及评测 RM 的方法。
sections:
  - {t: "Bradley–Terry 成对损失；多回答排序（Plackett–Luce）", id: bt}
  - {t: "结构：LM 主干 + 标量头；初始化自 SFT 模型", id: arch}
  - {t: "数据：偏好标注流程、标注一致性、对比对的构造（同一模型采样 vs 不同模型）", id: data}
  - {t: "ORM vs PRM；PRM 数据构造（人工步骤标注、Monte Carlo rollout 估计步骤价值）", id: prm}
  - {t: "生成式 RM / LLM-as-a-Judge、带推理的 RM", id: genrm}
  - {t: "问题：长度偏差、过优化（Gao et al. scaling）、分布外泛化", id: problems}
  - {t: "评测：RewardBench、偏好准确率、与下游 RL 效果的相关性", id: eval}
---

## Bradley–Terry 损失 {#bt}

{% include learn-fig.html src="posttrain/bt" cap="<b>Bradley–Terry 模型。</b>chosen 胜出的概率是奖励差的 sigmoid；奖励差为 0 时概率 0.5。" %}

人类标注给出的是成对比较：对同一个 prompt `x`，回答 `y_w`（chosen）比 `y_l`（rejected）好。Bradley–Terry 模型假设：

$$P(y_w \succ y_l \mid x) = \sigma\big(r(x,y_w) - r(x,y_l)\big)$$

对偏好数据做极大似然，得到 RM 的损失：

$$\mathcal L_{RM} = -\mathbb E_{(x,y_w,y_l)}\Big[\log\sigma\big(r_\theta(x,y_w) - r_\theta(x,y_l)\big)\Big]$$

两个推论：

- **奖励只有差值有意义。** 给所有奖励加同一个常数，损失不变。所以 RM 的绝对分数不能跨 prompt 直接比较，RL 时常做奖励归一化。
- **这就是一个二分类。** 输入一对回答，预测哪个更好，用交叉熵训练。偏好准确率就是分类准确率。

### 多回答排序（Plackett–Luce）

如果标注员对 K 个回答给出完整排序，可以拆成 `C(K,2)` 个成对比较（InstructGPT 的做法：一个 prompt 的所有对放进同一个 batch，避免过拟合）。也可以直接用 Plackett–Luce 模型：依次从剩余回答中选出最好的那个，

$$P(\tau) = \prod_{i=1}^{K} \frac{\exp r(x, y_{\tau(i)})}{\sum_{j\ge i}\exp r(x, y_{\tau(j)})}$$

K = 2 时退化成 Bradley–Terry。

## 结构 {#arch}

- **主干**：一个 Transformer 语言模型，去掉 lm_head；
- **标量头**：一个线性层 `d → 1`，作用在**最后一个 token**（通常是 EOS）的隐藏状态上，输出一个标量；
- **初始化**：从 SFT 模型初始化。它已经理解对话格式和回答内容，比从基座初始化收敛更快、更准。

规模上，RM 通常和策略模型差不多大或更大。InstructGPT 用了 6B 的 RM，因为 175B 的 RM 训练不稳定；后来的经验是 RM 越大，越不容易被策略钻空子。

## 数据 {#data}

### 偏好标注流程

1. 选 prompt：覆盖真实用户分布，加上专门的安全、困难 prompt；
2. 采样回答：每个 prompt 生成 2–4 个回答；
3. 标注：标注员按指南比较，给出偏好和强度（Llama 2 用“明显更好 / 更好 / 稍好 / 差不多”四档），有时还要标出原因或分维度打分（有用性、真实性、安全性）；
4. 质检：抽检、和专家标注对比、剔除低质量标注员。

### 标注一致性

偏好本身是有噪声的。InstructGPT 报告的标注员之间一致率约 73%；这意味着 **RM 的偏好准确率天花板大约也在 70% 出头**。提高一致性的办法：写清楚标注指南和优先级（比如“真实性优先于格式”）；对低一致性的对子做多人标注取多数；或者把强度很弱的对子剔除。

### 对比对的构造

- **同一模型采样**：回答风格相近，差异集中在内容质量上，RM 学到的是细粒度区别；而且分布和 RL 时策略的输出一致。
- **不同模型采样**：差异大，容易标注，但 RM 可能学到“识别哪个模型写的”这种捷径（如格式、长度、语气）。
- 实践中两者混合；随着 RL 迭代，用最新策略采样新数据重训 RM，保持 RM 在策略分布上的准确性（Llama 2 每周迭代一次）。

## ORM vs PRM {#prm}

{% include learn-fig.html src="posttrain/orm-prm" cap="<b>ORM 只给最终答案一个分，PRM 给每一步一个分。</b>同一个错误解答，ORM 只知道它错了，PRM 能指出错在第 4 步。" %}

- **ORM（Outcome Reward Model）**：对完整回答打一个分。标注便宜，但奖励稀疏，信用分配困难：一个长推理链最后错了，不知道是哪一步出的问题。
- **PRM（Process Reward Model）**：对推理的每一步打分。信号更密，能用于引导搜索（每一步保留 PRM 分数高的分支）。

### PRM 数据构造

1. **人工步骤标注**：OpenAI 的 PRM800K（Let's Verify Step by Step）让标注员对 MATH 解答的每一步标“正确 / 中性 / 错误”，共 80 万个步骤标签。质量高、成本极高。
2. **Monte Carlo rollout 估计**（Math-Shepherd 等）：从第 t 步之后让模型继续采样 N 次，如果有一定比例能得到正确答案，就认为第 t 步“有前途”。

$$v(s_t) \approx \frac{1}{N}\sum_{i=1}^{N} \mathbb 1\left[\text{rollout}_i \text{ 从 } s_t \text{ 出发答对}\right]$$

MC 估计完全自动，但有噪声：一个错误步骤之后，模型偶尔也能“歪打正着”得到正确答案；它估计的其实是当前策略的价值，而不是步骤本身的正确性。

### PRM 的现状

DeepSeek-R1 报告中把 PRM 列为“不成功的尝试”：步骤的边界难以定义；自动标注不准、人工标注不可扩展；把 PRM 用于 RL 时会被 reward hacking。所以目前大规模推理 RL 以**结果奖励**为主，PRM 更多用于测试时的搜索和数据筛选。

## 生成式 RM {#genrm}

标量 RM 把判断压缩成一个数，不能解释，也不能利用模型的推理能力。生成式 RM 让一个 LLM 直接用文字评判：

- **LLM-as-a-Judge**：给出评分标准，让模型输出分数或比较结果（“A 更好”）。可以用于成对比较或单个打分。
- **带推理的 RM**（Generative Verifier、DeepSeek-GRM 等）：先生成一段分析（检查事实、逐步验证），再给出判断。判断的正确率随思考长度和采样次数提升，可以做测试时扩展（多次判断取投票）。
- **训练**：可以用偏好数据做 SFT 或 RL（判断正确就给奖励）。

代价是推理成本高得多：标量 RM 一次前向，生成式 RM 要生成数百上千个 token。用于 RL 时这会显著拖慢 rollout。

## 问题 {#problems}

### 长度偏差

RM 普遍偏好更长的回答：标注员倾向于认为更详细的回答更好，RM 就学到了“长 = 好”。RL 后策略的回答越来越长，但信息量并没有增加。缓解办法：

- 数据层面：构造长度相近的对比对，或加入“简洁的更好”的对子；
- 训练层面：在 RM 中显式建模长度，把长度相关的部分剥离（ODIN）；
- RL 层面：加长度惩罚，或评测时用长度控制版指标（AlpacaEval LC）。

### 过优化（Gao et al. scaling）

{% include learn-fig.html src="posttrain/overopt" cap="<b>奖励过优化。</b>策略离初始策略越远，代理 RM 分越高，但真实（gold）奖励先升后降。" %}

Gao et al.（2022）用一个大 RM 当“真实奖励”，用它标注的数据训练小的代理 RM，再用代理 RM 做 RL。发现：

- 代理奖励随优化单调上升，而真实奖励**先升后降**；
- 真实奖励与 `d = √KL(π‖π_init)` 的关系可以拟合为 `R(d) = d·(α − β·d)`（RL）或 `d·(α − β·log d)`（best-of-n）；
- RM 越大、数据越多，峰值越高、出现得越晚。

这就是 Goodhart 定律：一个指标被当作优化目标后就不再是好指标。实践中用 KL 惩罚限制策略偏离、早停、RM 集成（取多个 RM 的均值或最小值）来缓解。

### 分布外泛化

RM 在训练分布上准确，但 RL 让策略生成训练时没见过的回答，RM 在这些地方的打分不可靠。策略会主动找到这些“漏洞”：重复某些讨好的句式、加入大量格式、用自信的语气说错误的内容。持续用最新策略的输出更新 RM 是最直接的办法。

## 评测 {#eval}

- **偏好准确率**：在留出的偏好对上，RM 给 chosen 的分数高于 rejected 的比例。
- **RewardBench**：覆盖对话、困难对话、安全、推理四个类别的公开 RM 评测集，对比对经过人工核对。RewardBench 2 换成了“1 个正确 vs 3 个错误”的形式，更难也更接近 best-of-N 场景。
- **与下游 RL 效果的相关性**：这才是最终目标，但研究发现 RewardBench 准确率和 RL 后的模型效果相关性并不强。原因包括：基准里的对子分布和 RL 时策略的输出不同；RL 需要的不只是排序正确，还要奖励在策略附近平滑、有区分度。可靠的做法是用 best-of-N 或小规模 RL 直接测一个 RM 带来的提升。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
RM = SFT 模型 + 标量头，在最后一个 token 上输出分数，用 Bradley–Terry 损失 `−log σ(r_w − r_l)` 训练，只有差值有意义。ORM 给整体一个分，PRM 给每步一个分（人工标注或 MC rollout 估计），大规模推理 RL 目前以结果奖励为主。主要问题：长度偏差、过优化（代理分涨、真实分先升后降）、分布外打分不可靠；对策是 KL 约束、RM 集成、持续用新策略数据重训。
</div>
