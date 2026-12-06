---
title: RLVR 与推理模型训练
dir: posttrain
order: 7
node: RLVR 与推理模型训练
topics: [rlvr, reasoning]
cover: /images/learn/posttrain/grpo.svg
lead: 推理模型（o1、DeepSeek-R1、Qwen3 思考模式）的核心训练方法是在可验证奖励上做强化学习。这是现在后训练面试追问最深的一块：GRPO 的每一项、DAPO/Dr.GRPO/GSPO 改了什么、R1 的流程、训练中会看到的现象，以及 RL 到底有没有让模型变得更强。
goals:
  - 说出各类可验证奖励的做法和坑，写出 GRPO 的完整目标（组内优势、k3 KL、clip）。
  - 逐条说明 DAPO、Dr.GRPO、GSPO 的改动及动机。
  - 复述 DeepSeek-R1 的训练流程和训练现象，说清 pass@k 争论的结论。
sections:
  - {t: "可验证奖励：数学答案匹配（规范化、符号等价）、代码单测、格式奖励、指令约束检查", id: reward}
  - {t: "无 critic 方法：REINFORCE++、RLOO（留一基线）、ReMax、GRPO", id: nocritic}
  - {t: "GRPO：组内归一化优势、序列级共享、k3 KL 估计、clip", id: grpo}
  - {t: "GRPO 改进", id: improve}
  - {t: "DeepSeek-R1 流程：R1-Zero（纯 RL）→ 冷启动 SFT → 推理 RL → 拒绝采样 + SFT → 全场景 RL；蒸馏到小模型", id: r1}
  - {t: "训练现象：回答长度增长、“aha moment”、熵坍缩、语言混杂", id: phenomena}
  - {t: "数据与课程：难度筛选（按通过率）、去重、去污染、课程学习", id: data}
  - {t: "测试时扩展：best-of-N、多数投票、PRM 引导搜索、思考长度控制（budget forcing）", id: tts}
  - {t: "争论：RL 是否扩展能力边界（pass@k 分析）", id: passk}
---

RLVR（Reinforcement Learning with Verifiable Rewards）用程序代替奖励模型：答案对就给 1，错就给 0。没有 RM，就没有 RM 可被钻的空子，于是可以训很久、训很多步。这正是长推理能力能“练”出来的前提。

## 可验证奖励 {#reward}

| 任务 | 怎么判 | 坑 |
|:---|:---|:---|
| 数学 | 从 `\boxed{}` 等位置抽取最终答案，与标准答案比较 | 需要规范化（去空格、单位、`0.5` 与 `1/2`、区间写法）；用 SymPy 做符号等价（`math-verify` 等库）；抽取失败要和答错区分 |
| 代码 | 在沙箱里跑单元测试，全部通过才算对（或按通过比例给分） | 测试覆盖不足会放过错误代码；超时和环境错误要单独处理；防止模型篡改测试 |
| 格式 | 是否按要求输出 `<think>…</think>` 和答案 | 只作为辅助奖励，权重过大会导致模型只学格式 |
| 指令约束 | 用程序检查“不超过 100 字”“包含 3 个要点”“用 JSON 输出”等（IFEval 类） | 约束要可程序化验证 |

奖励设计的原则：**尽量二值、尽量难以被钻空子**。部分分数（比如代码按通过测试比例给分）能让信号更密，但也给了模型“只做简单的测试用例”的空间。

## 无 critic 方法 {#nocritic}

PPO 需要一个和策略一样大的 critic，而且在 LLM 上 critic 很难学准（每个 token 位置的价值估计）。既然奖励只在末尾、转移确定，可以直接用**同一个 prompt 的多个采样**互相当基线：

| 方法 | 基线 | 说明 |
|:---|:---|:---|
| ReMax | 同一 prompt 的贪心解码回答的奖励 | 每个 prompt 多一次贪心生成 |
| RLOO | 同组其他 `G−1` 个回答的平均奖励（留一） | 基线不包含自身，估计无偏 |
| GRPO | 组内均值，并除以组内标准差 | 最流行，DeepSeekMath 提出 |
| REINFORCE++ | 全局 batch 的奖励均值和标准差 | 不依赖组采样；加入 PPO 的 clip 和 token 级 KL |

RLOO 的优势：

$$\hat A_i = r_i - \frac{1}{G-1}\sum_{j\ne i} r_j$$

## GRPO {#grpo}

{% include learn-fig.html src="posttrain/grpo" cap="<b>GRPO 的组内归一化优势。</b>同一道题采样 G 个回答，用组内均值和标准差归一化奖励；每个回答的所有 token 共享这一个优势。" %}

### 组内归一化优势、序列级共享

对每个 prompt 采样 `G` 个回答（常用 8–64），得到奖励 `r_1, …, r_G`：

$$\hat A_{i,t} = \frac{r_i - \mathrm{mean}(\{r_j\})}{\mathrm{std}(\{r_j\})}$$

回答 i 的**每个 token 都用同一个优势**。直觉：这道题上比同伴做得好的回答，它的每个 token 都被鼓励。

一个重要的推论：**如果一组回答全对或全错，所有优势都为 0，这组数据对梯度没有任何贡献。** 这是后面动态采样和难度筛选的出发点。

### k3 KL 估计、clip

GRPO 的目标：

$$\mathcal J = \frac1G\sum_{i=1}^{G}\frac{1}{\lvert o_i\rvert}\sum_{t}\Big\{\min\big(\rho_{i,t}\hat A_{i,t},\ \text{clip}(\rho_{i,t},1-\epsilon,1+\epsilon)\hat A_{i,t}\big) - \beta\,\mathbb D_{KL}^{(i,t)}\Big\}$$

- `ρ_{i,t} = π_θ(o_{i,t}) / π_old(o_{i,t})`，clip 和 PPO 一样；
- KL 不放进奖励，而是直接加在损失里；
- KL 用 **k3 估计**（Schulman 的近似 KL 博客），对每个采样到的 token：

$$\mathbb D_{KL} \approx \frac{\pi_{ref}}{\pi_\theta} - \log\frac{\pi_{ref}}{\pi_\theta} - 1$$

k3 永远非负，无偏，方差比直接用 `log(π_θ/π_ref)`（k1）小。

- `1/|o_i|` 是**按序列长度平均**，后面会看到这一点被 DAPO 和 Dr.GRPO 指出有偏。

## GRPO 改进 {#improve}

{% include learn-fig.html src="posttrain/clip-higher" cap="<b>DAPO 的 clip-higher。</b>低概率 token 在标准 clip 下几乎无法被提升；放宽上界后，探索性的 token 能被更快地学到。" %}

### DAPO：clip-higher、动态采样、token 级损失、超长惩罚

DAPO（字节 Seed，2025）在 Qwen2.5-32B 上用 50% 的训练步数超过了 R1-Zero-32B 的 AIME 分数。四个改动：

1. **clip-higher**：把 clip 的上下界解耦，`ε_low = 0.2`、`ε_high = 0.28`。标准 clip 下，一个概率 0.01 的 token 一步最多涨到 0.012，而概率 0.9 的 token 可以涨到 1.08（被截到 1），低概率的探索性 token 几乎学不动，导致熵坍缩。放宽上界缓解了这个问题。
2. **动态采样**：如果一组回答全对或全错，优势为 0，没有梯度。DAPO 过滤掉这些组，持续采样直到 batch 中填满有效的组。保证每一步的有效样本数稳定。
3. **token 级损失**：GRPO 先在序列内平均、再在序列间平均，长回答中每个 token 的权重被稀释。一条很长的错误回答（比如重复、乱码）每个 token 受到的惩罚反而更小。DAPO 改为把一个 batch 内所有 token 放在一起平均。
4. **超长惩罚**：被截断的回答直接给 0 分会引入噪声（可能推理是对的，只是没写完）。DAPO 先把截断样本从损失中屏蔽（overlong filtering），再加一个软惩罚：长度超过阈值后，惩罚随长度线性增加。

DAPO 还去掉了 KL 项：推理 RL 中模型本来就要大幅偏离初始分布，KL 约束会限制这种偏离。

### Dr.GRPO：去掉长度归一化与 std 归一化

Dr.GRPO（Liu et al. 2025，“Understanding R1-Zero-Like Training”）指出 GRPO 目标中的两个偏差：

- **长度偏差**：`1/|o_i|` 让错误回答越长，每个 token 的惩罚越小，模型学到“答错时写长一点”。这可能是回答长度持续增长的一部分原因。
- **难度偏差**：除以组内标准差，使得太简单或太难的题（std 很小）获得更大的权重。

修正方法很简单：去掉 `1/|o_i|`（用一个常数代替），去掉 std 归一化，只减均值。修正后同等准确率下回答更短，token 效率更高。

### GSPO：序列级重要性比率与 clip

GSPO（Qwen 团队，2025）认为 GRPO 的问题出在**奖励是序列级的，重要性比率却是 token 级的**。单个 token 的比率噪声很大，长序列上累积起来会导致训练不稳定，在 MoE 模型上尤其严重（同一个 token 在新旧策略下可能路由到不同专家）。

GSPO 改用长度归一化的**序列级比率**：

$$s_i(\theta) = \Big(\frac{\pi_\theta(o_i\mid x)}{\pi_{old}(o_i\mid x)}\Big)^{1/\lvert o_i\rvert} = \exp\Big(\frac{1}{\lvert o_i\rvert}\sum_t\log\frac{\pi_\theta(o_{i,t})}{\pi_{old}(o_{i,t})}\Big)$$

并在序列级别做 clip：一条回答要么整体被裁剪，要么整体保留。Qwen3 的 RL 训练使用了 GSPO，MoE 模型不再需要“路由回放”等额外稳定手段。

### 其他方向：KL 项是否保留、熵正则、优势塑形

- **KL 项**：推理 RL 中很多工作（DAPO、Open-Reasoner-Zero）直接去掉 KL，让模型自由偏离；也有工作保留一个小的 KL 或定期重置 reference（ProRL）来维持稳定。
- **熵正则**：加熵奖励防止熵坍缩，但系数很难调，容易让熵爆炸。更精细的做法是只对高熵的“分叉 token”（约占 20%）做更新，或对低熵 token 降低更新权重。
- **优势塑形**：对长度做奖励塑形（正确的回答中越短越好）；对正负样本使用不同权重；把奖励和难度挂钩。

### 2026：ScaleRL 与 RL 的扩展曲线

ScaleRL（ICLR 2026 oral）用大量实验把 RL 的表现与算力的关系拟合成 **sigmoid 曲线**，分开估计两个量：渐近上限 A（投入无限算力最终能达到的表现）和爬升效率 B（多快接近上限）。结论是：损失的聚合方式、优势归一化、离策略程度等算法细节主要影响**效率**；模型规模、上下文长度、损失函数类型等影响**上限**。这为比较 RL 改进提供了方法：小算力下领先的方法，不一定有更高的上限，需要用拟合的曲线外推再判断。

## DeepSeek-R1 流程 {#r1}

{% include learn-fig.html src="posttrain/r1-pipeline" cap="<b>DeepSeek-R1 的两条路线。</b>R1-Zero 证明纯 RL 能涌现长推理；R1 用四个阶段解决可读性和通用能力，再蒸馏到小模型。" %}

**R1-Zero**：直接在 DeepSeek-V3-Base 上做 GRPO，只用准确率奖励和格式奖励，不做任何 SFT。AIME 2024 pass@1 从 15.6% 涨到 71.0%（多数投票 86.7%）。问题是可读性差、中英文混杂。

**R1** 的四个阶段：

1. **冷启动 SFT**：用几千条高质量长 CoT 数据（人工整理、可读性好）微调基座，给 RL 一个更好的起点和统一的输出格式；
2. **推理 RL**：在数学、代码、科学、逻辑题上做 GRPO，加入**语言一致性奖励**（思考中目标语言词的比例），解决语言混杂；
3. **拒绝采样 + SFT**：用 RL 后的模型对大量 prompt 采样，保留正确且可读的回答，得到约 60 万条推理数据；再加上约 20 万条非推理数据（写作、问答、翻译等，复用 V3 的 SFT 数据），从基座重新做 SFT；
4. **全场景 RL**：推理任务用规则奖励，通用任务用 RM（有用性只评估最终回答，无害性评估整个输出），对齐人类偏好。

**蒸馏到小模型**：用 R1 生成的 80 万条数据对 Qwen 和 Llama 的 1.5B–70B 模型直接做 SFT。蒸馏出的 Qwen-32B 明显好于在同一个 32B 基座上直接做大规模 RL 的结果。结论：**小模型自己探索不出长推理模式，从大模型蒸馏更经济有效**。

## 训练现象 {#phenomena}

{% include learn-fig.html src="posttrain/length-growth" cap="<b>R1-Zero 训练中回答长度和准确率同时增长。</b>长度不是被直接奖励的，是模型自己“发现”的：思考得越多越容易答对。" %}

- **回答长度增长**：训练中平均回答长度从几百 token 稳定增长到上万 token。模型学会了用更多的计算来解决更难的问题。注意 Dr.GRPO 指出其中一部分增长来自长度归一化的偏差。
- **“aha moment”**：R1-Zero 在训练中途开始出现“Wait, wait. That's an aha moment I can flag here”这样的反思，回过头检查和修正之前的步骤。后来的研究发现基座模型本身就有少量自我反思的行为，RL 放大了它而不是凭空创造了它。
- **熵坍缩**：策略熵在训练早期迅速下降，模型对少数推理路径变得过度自信，探索停止，性能进入平台期。见[调试场景]({{ '/interview/learn/posttrain/12-debug/' | relative_url }}#entropy)。
- **语言混杂**：思考过程中英文混杂，尤其当 prompt 不是英文时。R1 用语言一致性奖励解决，代价是推理性能略有下降。

### 熵坍缩的协方差解释（2025–2026）

Cui et al.（2025）给出了熵坍缩的机制：在 softmax 策略下，一步策略梯度更新后熵的变化约等于 **−Cov(log π(a), A(a))**（在当前策略下的协方差）。高概率且高优势的动作被进一步强化、低概率且低优势的动作被进一步压低，这两种情况都让熵下降；由于正确答案通常已经是高概率路径，熵会持续减小。

据此提出的 **Clip-Cov**（随机挑出一小部分协方差最高的 token，不对它们回传梯度）和 **KL-Cov**（对协方差最高的 token 加 KL 惩罚）只限制少数驱动熵下降的 token，比全局熵正则更稳定，已并入 verl。监控时看熵曲线、pass@1 与大 k 的 pass@k 之间的差距，以及回答的多样性。

## 数据与课程 {#data}

- **难度筛选（按通过率）**：对每道题用初始模型采样 8–16 次，算通过率。通过率为 0（太难，学不到）和 1（太简单，没有梯度）的题去掉；保留中间的。训练过程中模型变强，原来中等的题变简单，需要定期重新筛选。
- **去重**：题目近似去重，防止模型记住特定题目的答案。
- **去污染**：和 AIME、MATH-500、LiveCodeBench 等评测集做 n-gram 和语义去重。很多开源数学数据集都混入了评测题。
- **答案质量**：标准答案本身错误或有歧义的题会带来错误的奖励信号，需要清洗（比如用多个强模型交叉验证答案）；也要去掉选择题和是非题，因为它们可以靠猜蒙对。
- **课程学习**：先易后难，或者按通过率动态调整采样权重，让每个 batch 的平均难度和模型当前能力匹配。上下文长度也常分阶段增加（如 8K → 16K → 32K）。

## 测试时扩展 {#tts}

训练完的模型还可以在推理时花更多计算换准确率：

- **best-of-N**：采样 N 个回答，用 RM 或验证器选最好的一个。效果取决于选择器的质量；N 很大时会出现对 RM 的过优化。
- **多数投票（self-consistency）**：采样 N 次，取出现最多的最终答案。不需要 RM，对有确定答案的任务很有效。
- **PRM 引导搜索**：在推理的每一步用 PRM 打分，做 beam search 或树搜索，保留分数高的分支。计算量相同时比 best-of-N 更有效（尤其在难题上），但依赖 PRM 的质量。
- **思考长度控制（budget forcing）**：s1（Muennighoff et al. 2025）用 1000 条数据 SFT 一个模型，然后在推理时控制思考长度：想停止时强制插入结束思考的 token；想延长时在模型试图结束思考时插入“Wait”，让它继续想。准确率随思考长度提升。Qwen3 的思考预算也是类似思路。

**顺序扩展**（让一条思考链变长）和**并行扩展**（采样多条再聚合）可以组合使用。

## 争论：RL 是否扩展能力边界 {#passk}

{% include learn-fig.html src="posttrain/passk" cap="<b>RL 前后的 pass@k 曲线。</b>小 k 时 RL 模型更好；k 足够大时基座模型反超。" %}

Yue et al.（2025）“Does Reinforcement Learning Really Incentivize Reasoning Capacity”的实验：在数学、代码和视觉推理上比较基座和 RLVR 后模型的 pass@k：

- k 小时（pass@1），RL 模型明显更好；
- k 增大到数百时，**基座模型的 pass@k 追平并反超** RL 模型；
- RL 模型能解的题几乎都是基座在大 k 下也能解的。

他们的结论是：当前的 RLVR 主要是**提高采样效率**，把基座已有的正确路径的概率提上来，而不是教会新的推理能力；同时由于熵下降，探索的覆盖面反而变窄了。而**蒸馏**能真正引入新的推理模式。

反方的观点：ProRL（NVIDIA）等工作发现，训练足够长、并配合 KL 控制和参考模型重置后，RL 模型在一些任务上的 pass@k 在大 k 时也超过基座，尤其是在基座原本很差的任务上。

面试时可以这样回答：现有证据表明短期 RLVR 主要在做“锐化”，提升 pass@1；能否扩展边界取决于训练时长、探索是否被保持、任务是否超出基座的能力范围，这还是一个开放问题。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
RLVR 用规则判分代替 RM。GRPO：每题采 G 个，`Â = (r − mean)/std` 共享给整条回答，PPO 式 clip + k3 KL，无 critic；全对全错的组没有梯度。DAPO：clip-higher、动态采样、token 级损失、超长软惩罚、去 KL。Dr.GRPO：去长度归一化和 std 归一化。GSPO：序列级比率与 clip，MoE 更稳。R1：Zero 纯 RL → 冷启动 SFT → 推理 RL（加语言一致性奖励）→ 拒绝采样 SFT → 全场景 RL → 蒸馏。pass@k 显示 RL 主要提升采样效率。
</div>
