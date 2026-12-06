---
title: 蒸馏
dir: posttrain
order: 8
node: 蒸馏
topics: [distill]
cover: /images/learn/posttrain/kl-modes.svg
lead: 蒸馏让小模型继承大模型的能力，是推理模型落地到小尺寸的主要手段。这一篇讲黑盒与白盒两种蒸馏、前向和反向 KL 的区别、为什么要 on-policy，以及推理能力蒸馏和跨 tokenizer 蒸馏的做法。
goals:
  - 区分序列级（黑盒）和 logits 级（白盒）蒸馏的做法、要求和信号量。
  - 用图解释前向 KL 的 mode covering 和反向 KL 的 mode seeking。
  - 说清 on-policy 蒸馏解决的问题、做法，以及它和 RL 的关系。
sections:
  - {t: "黑盒蒸馏（序列级）", id: blackbox}
  - {t: "白盒蒸馏（logits 级）", id: whitebox}
  - {t: "散度选择", id: divergence}
  - {t: "On-policy 蒸馏", id: onpolicy}
  - {t: "推理能力蒸馏", id: reasoning}
  - {t: "跨 tokenizer 蒸馏", id: crosstok}
---

## 黑盒蒸馏（序列级） {#blackbox}

**做法**：教师对一批 prompt 生成回答，学生在这些回答上做普通的 SFT。Alpaca 用 text-davinci-003 的输出训练 LLaMA-7B，DeepSeek-R1 用 R1 的 80 万条输出训练 Qwen 和 Llama 的小模型，都是这种方式。

从优化目标看，序列级蒸馏是在教师的**采样**上做极大似然，相当于用蒙特卡洛估计最小化序列级的前向 KL：

$$\min_\theta\ \mathbb E_{y\sim p_T(\cdot\mid x)}\big[-\log p_S(y\mid x)\big]$$

**特点**：

- 只需要教师的输出文本，**可以用闭源 API**，可以跨 tokenizer、跨架构；
- 信号是 one-hot 的：每个位置只告诉学生“教师选了哪个 token”，不告诉它其他 token 的相对可能性；
- 可以在生成后做筛选（正确性、可读性、长度），这一步对推理蒸馏非常关键。

## 白盒蒸馏（logits 级） {#whitebox}

**做法**：在每个位置上，让学生的完整分布去逼近教师的完整分布（Hinton 的经典 KD）：

$$\mathcal L_{KD} = \sum_t \mathrm{KL}\Big(p_T(\cdot\mid y_{<t})\ \Big\|\ p_S(\cdot\mid y_{<t})\Big)$$

通常和硬标签的交叉熵加权组合，并可以用温度 `T` 软化两个分布（损失乘以 `T²` 保持梯度尺度）。

**信号更丰富**：教师的分布告诉学生“这里 `猫` 是 0.6、`狗` 是 0.3、`车` 几乎为 0”，包含了类别间的相似性（Hinton 所说的“暗知识”）。同样的数据量下，白盒蒸馏通常比黑盒学得更好、更快。Gemma 2 的小模型、Llama 3.2 的 1B/3B 都用了 logits 蒸馏做预训练。

**要求**：

- **相同 tokenizer**（或者做词表对齐），否则两个分布的支撑集不同，无法逐 token 比较；
- 训练时要跑教师的前向，或者预先存下教师的 logits。存全词表 logits 太大（十几万维 × 每个 token），通常只存 top-k（比如 top-64）概率，其余视为 0 或均匀分配。

## 散度选择 {#divergence}

{% include learn-fig.html src="posttrain/kl-modes" cap="<b>前向 KL 与反向 KL。</b>教师是双峰分布，学生只能表示单峰：前向 KL 让学生横跨两个峰，反向 KL 让学生只拟合其中一个峰。" %}

### 前向 KL：mode covering

$$\mathrm{KL}(p_T\|p_S) = \sum_y p_T(y)\log\frac{p_T(y)}{p_S(y)}$$

期望在教师分布下取。教师有概率的地方，如果学生概率很小，`log(p_T/p_S)` 会非常大，所以学生被迫**覆盖教师的所有模式**。学生容量不足时，它会把概率摊开，在两个峰之间的“低谷”上也放概率，生成时就会采到教师认为不该出现的 token。

### 反向 KL：mode seeking

$$\mathrm{KL}(p_S\|p_T) = \sum_y p_S(y)\log\frac{p_S(y)}{p_T(y)}$$

期望在学生分布下取。学生在教师概率很小的地方放概率会受到重罚，而“漏掉”教师的某个模式则没有惩罚。于是学生会**集中在教师的一个主要模式上**，生成更精确，但多样性下降。MiniLLM 认为对生成任务来说反向 KL 更合适：宁可少说，不要说错。

### JSD / 混合

- **JSD**：`½KL(p_T‖M) + ½KL(p_S‖M)`，`M = (p_T + p_S)/2`，介于两者之间，有界；
- **广义 JSD**（GKD）：用系数 `β` 控制 `M = βp_T + (1−β)p_S`，`β → 0` 和 `β → 1` 时分别接近前向和反向 KL；
- **偏斜 KL**（DistiLLM）：在 KL 的一侧混入另一个分布，避免数值不稳定。

经验上没有通用最优的散度，GKD 论文中不同任务的最佳选择不同。

## On-policy 蒸馏 {#onpolicy}

{% include learn-fig.html src="posttrain/onpolicy-distill" cap="<b>离线蒸馏 vs on-policy 蒸馏。</b>区别在于谁来生成训练用的序列：离线时是教师，on-policy 时是学生自己。" %}

### 问题：exposure bias

离线蒸馏中，学生总是在**教师生成的前缀**上学习下一个 token。推理时，学生在**自己生成的前缀**上继续生成。学生一旦犯了一个教师不会犯的错误，就进入了训练时从没见过的状态，不知道如何纠正，错误会逐步累积。这和 SFT 的 exposure bias 是同一个问题。

### 做法

1. 学生对 prompt 采样生成回答；
2. 教师对学生生成的序列做一次前向，给出每个位置上的分布或对数概率；
3. 在学生的序列上最小化学生与教师的散度（通常是反向 KL）。

GKD（Agarwal et al. 2024）把 on-policy 数据和离线数据按比例混合；MiniLLM 用策略梯度优化序列级的反向 KL。Qwen3 的小模型用“离线蒸馏 + on-policy 蒸馏”两阶段，报告 on-policy 蒸馏用 RL 约 1/10 的 GPU 时间就达到了更好的效果。

### 与 RL 的关系

把逐 token 的反向 KL 展开：

$$\mathrm{KL}(p_S\|p_T) = \mathbb E_{y\sim p_S}\Big[\sum_t \big(\log p_S(y_t\mid y_{<t}) - \log p_T(y_t\mid y_{<t})\big)\Big]$$

这等价于一个 RL 问题：学生是策略，**每个 token 的奖励是 `log p_T − log p_S`**。和 RLVR 相比，它的奖励是**稠密的**（每个 token 都有），而不是只在末尾有一个 0/1。所以 on-policy 蒸馏收敛快得多，但上限受教师限制。

### 2026：专家 RL + on-policy 蒸馏合并

On-policy 蒸馏已进入大模型后训练的主流程。DeepSeek-V4 的做法是：先针对数学、代码、Agent 等领域分别训练专家模型（各自 SFT + RL，避免不同领域的奖励相互干扰），再用 on-policy 蒸馏把各个专家的能力合并进一个模型——学生在自己生成的序列上，逐 token 向对应领域专家的分布对齐。小模型也直接从旗舰模型 on-policy 蒸馏，比各自跑 RL 便宜得多。与离线蒸馏（拒绝采样 SFT）相比，on-policy 蒸馏在学生自己会走到的状态上纠错，没有暴露偏差。

## 推理能力蒸馏 {#reasoning}

### 长 CoT 数据

- **正确性筛选**：只保留最终答案正确的回答（拒绝采样）。对一道题可以采多次，保留多条不同的正确推理；
- **可读性过滤**：去掉语言混杂、格式混乱、包含大段重复的回答；
- **长度控制**：过长的推理会让小模型难以学习、推理成本也高。可以在多条正确回答中优先选较短的，或者按题目难度设长度上限。

数据量的经验：s1 只用 1000 条精选的高难度长 CoT 数据就让 32B 模型获得了很强的推理能力；LIMO 用 817 条。数据的**难度和质量**比数量重要。但对小模型（1.5B–7B），通常需要几十万条数据。

### 小模型直接 RL 不如蒸馏

DeepSeek-R1 的对照实验：在 Qwen-32B 基座上做大规模 RL（类似 R1-Zero），效果和 QwQ-32B-Preview 相当，明显低于直接用 R1 数据蒸馏的 32B 模型。原因：

- 小模型的基础能力有限，RL 的探索很难发现长推理、自我验证这样的复杂模式；
- RL 主要在放大模型已有的能力（见 RLVR 篇的 pass@k 讨论），模型里没有的东西放大不出来；
- 蒸馏直接把大模型已经发现的推理模式“教”给小模型。

实际中常见的组合是：先蒸馏，再在蒸馏后的小模型上做 RL 进一步提升。

## 跨 tokenizer 蒸馏 {#crosstok}

### 困难

教师和学生的词表不同时，同一段文本被切成不同的 token 序列：教师的第 5 个 token 可能对应学生的第 3–4 个 token。逐位置的分布既不对齐，也不在同一个空间里，KL 无法直接计算。

### 方法

- **序列级蒸馏**：最简单，只用教师生成的文本，天然跨 tokenizer。代价是丢掉了分布信息。
- **按文本片段对齐**：找到两种切分中边界对齐的片段（字符偏移相同的位置），在这些片段上比较序列概率；或者用动态规划对齐两种 token 序列（MinED、ULD 等方法）。
- **词表映射**：对两个词表中相同或相近的 token 建立映射，把教师分布投影到学生词表上。只能覆盖共享的部分。
- **字节/字符层面比较**：把两个模型的 token 级概率都转换成字节级（或字符级）的下一个字节分布，在共同的字节空间上计算散度。理论上最干净，实现上需要对每个模型做 token 到字节的概率边缘化。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
黑盒蒸馏：教师生成文本，学生 SFT，可用 API、可跨 tokenizer，信号是 one-hot。白盒蒸馏：逐 token 逼近教师分布，信号丰富，需同一 tokenizer 和教师前向。前向 KL 覆盖所有模式（会摊开概率），反向 KL 只追主模式（精确但少多样性）。on-policy 蒸馏让学生自己采样、教师逐 token 打分，消除 exposure bias，等价于奖励为 `log p_T − log p_S` 的稠密 RL。小模型的推理能力蒸馏优于直接 RL。
</div>
