---
title: 直接偏好优化家族
dir: posttrain
order: 6
node: 直接偏好优化家族
topics: [dpo]
cover: /images/learn/posttrain/dpo-flow.svg
lead: DPO 把“训练 RM 再做 PPO”压成一个分类损失，不需要采样、不需要 critic，几行代码就能跑。这一篇完整推导 DPO，讲清 β 和梯度权重的含义，再看它的问题和一长串变体。
goals:
  - 从带 KL 约束的奖励最大化出发，四步推出 DPO 损失。
  - 解释 DPO 梯度中的权重项，以及 likelihood displacement 的成因。
  - 区分 IPO、cDPO、RPO、KTO、ORPO、SimPO、迭代 DPO 各自改了什么。
sections:
  - {t: "DPO：推导（闭式最优策略 → 隐式奖励 → BT 似然）、β 的含义、梯度权重", id: dpo}
  - {t: "问题：off-policy、likelihood displacement、长度偏差、过拟合", id: problems}
  - {t: "变体", id: variants}
  - {t: "数据：on-policy 采样偏好对、RM 打分构造 chosen/rejected、难负例", id: data}
---

## DPO {#dpo}

{% include learn-fig.html src="posttrain/dpo-flow" cap="<b>DPO 推导的四步。</b>关键在于最优策略和奖励一一对应，配分函数在成对的差值里消掉。" %}

### 推导

**第 1 步：RLHF 的目标。** 在 KL 约束下最大化奖励：

$$\max_\pi\ \mathbb E_{x,\,y\sim\pi}\big[r(x,y)\big] - \beta\,\mathrm{KL}\big(\pi(\cdot\mid x)\,\|\,\pi_{ref}(\cdot\mid x)\big)$$

**第 2 步：闭式最优策略。** 这个问题对每个 x 都有解析解（用拉格朗日乘子或把目标改写成一个 KL 散度即可得到）：

$$\pi^*(y\mid x) = \frac{1}{Z(x)}\,\pi_{ref}(y\mid x)\exp\Big(\frac{1}{\beta}r(x,y)\Big)$$

`Z(x)` 是配分函数，要对所有可能的回答求和，无法计算。

**第 3 步：反解出隐式奖励。** 两边取对数并整理：

$$r(x,y) = \beta\log\frac{\pi^*(y\mid x)}{\pi_{ref}(y\mid x)} + \beta\log Z(x)$$

这说明：**任何一个策略都对应一个奖励**，奖励可以用策略和 reference 的对数概率比来表示。

**第 4 步：代入 Bradley–Terry。** BT 模型只用到两个回答的奖励差，`β log Z(x)` 对同一个 x 是常数，相减后正好抵消：

$$\mathcal L_{DPO} = -\mathbb E\Big[\log\sigma\Big(\beta\log\frac{\pi_\theta(y_w\mid x)}{\pi_{ref}(y_w\mid x)} - \beta\log\frac{\pi_\theta(y_l\mid x)}{\pi_{ref}(y_l\mid x)}\Big)\Big]$$

于是不需要单独训练 RM，直接在偏好数据上优化策略即可。论文标题“Your Language Model is Secretly a Reward Model”说的就是这件事：`β log(π_θ/π_ref)` 就是隐式奖励。

实现上需要四个对数概率：策略和 reference 分别对 chosen、rejected 的序列对数概率（逐 token logprob 在回答部分求和）。reference 的两个值可以预先算好。

### β 的含义

β 是 KL 约束的强度，也是隐式奖励的温度：

- β 大：策略被强约束在 reference 附近，偏好学得保守；
- β 小：允许策略大幅偏离，学得激进，但更容易过拟合偏好数据。

常用 β 在 0.01–0.5 之间，0.1 是最常见的默认值。

### 梯度权重

对 θ 求梯度：

$$\nabla_\theta\mathcal L = -\beta\,\mathbb E\Big[\underbrace{\sigma\big(\hat r_\theta(x,y_l) - \hat r_\theta(x,y_w)\big)}_{\text{权重}}\big(\nabla\log\pi_\theta(y_w\mid x) - \nabla\log\pi_\theta(y_l\mid x)\big)\Big]$$

其中 `r̂ = β log(π_θ/π_ref)`。括号里的部分：提高 chosen 的概率、降低 rejected 的概率。**权重**是“隐式奖励把这对排错的程度”：已经排对且差距很大的对子权重接近 0，排错的对子权重接近 1。这是一种自动的难例挖掘；没有这个权重（直接最大化 chosen、最小化 rejected 的对数概率差）模型会很快退化。

## 问题 {#problems}

### off-policy

DPO 的偏好数据通常是事先收集的，不是当前策略生成的。训练过程中策略在变，但数据不变，学到的东西可能不适用于策略自己会生成的回答。这也是 DPO 通常弱于 PPO 等在线方法的主要原因（Xu et al. 2024 “Is DPO Superior to PPO”）：PPO 每一轮都在自己的分布上探索、被 RM 纠正。

### likelihood displacement

{% include learn-fig.html src="posttrain/dpo-displacement" cap="<b>DPO 训练中常见的现象：</b>chosen 和 rejected 的对数概率一起下降，只是 rejected 降得更快，margin 在增大。" %}

DPO 只约束 chosen 与 rejected 的**差**。当两者很相似（共享大量 token）时，提升 chosen、压低 rejected 的梯度会在共享部分互相抵消，最省力的方式是两个一起往下走。chosen 概率下降意味着概率质量流到了其他回答上，可能是更差的回答，甚至出现乱码或语言切换。对策：

- 加入 chosen 上的 SFT 损失（RPO）；
- 用 DPOP 等正则，惩罚 chosen 概率低于 reference；
- 增大 β；
- 构造差异更大的偏好对，或者使用 on-policy 数据。

### 长度偏差

偏好数据中 chosen 往往比 rejected 长。DPO 的隐式奖励是序列对数概率之和，与长度相关，模型会学到“写长一点更容易被偏好”。SimPO 和 R-DPO 都针对这个问题。

### 过拟合

偏好数据有限，DPO 可以把训练集上的偏好准确率推到接近 100%，隐式奖励的 margin 持续增大。这时策略往往已经偏离 reference 很远。一般 DPO 只训 1–2 个 epoch，并监控验证集上的 margin 和生成质量。

## 变体 {#variants}

### IPO、cDPO、RPO

- **IPO**（Identity PO）：DPO 中的 sigmoid 让模型可以把 margin 推向无穷，确定性偏好下会过拟合。IPO 改成平方损失，把 margin 回归到一个固定目标值 `1/(2τ)`：`L = (h_θ − 1/(2τ))²`，其中 `h_θ` 是对数概率比的差。
- **cDPO**（conservative DPO）：假设偏好标签有 ε 的概率是错的，用标签平滑：`L = (1−ε)·L_DPO(y_w, y_l) + ε·L_DPO(y_l, y_w)`。
- **RPO**：DPO 损失加上 chosen 上的 NLL 损失，`L = L_DPO + α·L_NLL(y_w)`。Llama 3 用了这种组合，防止 chosen 概率下降。

### KTO、ORPO、SimPO

- **KTO**（Kahneman–Tversky Optimization）：不需要成对数据，只需要单条回答加上“好/坏”的标签。借用前景理论：人对损失比对收益更敏感。每条样本的价值函数相对于一个参考点（策略与 reference 的 KL 估计）计算，好样本和坏样本用不同的权重。适合点赞/点踩这种天然非成对的数据。
- **ORPO**：不需要 reference 模型，把偏好对齐并入 SFT。损失 = chosen 上的 NLL + λ × 赔率比损失 `−log σ(log odds(y_w) − log odds(y_l))`，其中 `odds = p/(1−p)`。一个阶段完成 SFT 和对齐。
- **SimPO**：同样不需要 reference。用**长度归一化**的平均对数概率作为隐式奖励，并加上目标 margin `γ`：

$$\mathcal L_{SimPO} = -\log\sigma\Big(\frac{\beta}{\lvert y_w\rvert}\log\pi_\theta(y_w\mid x) - \frac{\beta}{\lvert y_l\rvert}\log\pi_\theta(y_l\mid x) - \gamma\Big)$$

长度归一化让奖励和生成时的平均 logprob 一致，缓解长度偏差；不用 reference 省显存。

### 迭代 / 在线 DPO、Self-Rewarding、SPIN

- **迭代 DPO**：每一轮用当前策略对 prompt 采样多个回答，用 RM 或人工打分构造新的偏好对，再训一轮 DPO。数据变成 on-policy 的，弥补了 DPO 的主要缺陷。Llama 3 的 6 轮迭代就是这种方式。
- **在线 DPO**：把迭代推到极致，每个 batch 都现采现标（用 RM 或 LLM judge 选 chosen/rejected）。
- **Self-Rewarding**：模型自己当 judge 给自己的回答打分，构造偏好对，迭代 DPO。生成能力和评判能力一起提升。
- **SPIN**（Self-Play Fine-Tuning）：把 SFT 数据中的人类回答当 chosen，模型自己生成的回答当 rejected，迭代训练，直到模型分不出两者。不需要额外的偏好标注。

| 方法 | 需要 reference | 需要成对数据 | 主要改进 |
|:---|:---:|:---:|:---|
| DPO | 是 | 是 | 基线 |
| IPO | 是 | 是 | 平方损失防过拟合 |
| RPO | 是 | 是 | 加 NLL 防 chosen 概率下降 |
| KTO | 是 | 否 | 单条好/坏标签 |
| ORPO | 否 | 是 | 合并 SFT 与对齐 |
| SimPO | 否 | 是 | 长度归一化 + margin |

## 数据 {#data}

DPO 的效果很大程度上由偏好对决定：

- **on-policy 采样偏好对**：用当前策略（或其 SFT 版本）对每个 prompt 采样 4–8 个回答，再挑出 chosen 和 rejected。数据和策略分布一致，效果显著好于用其他模型的回答。
- **RM 打分构造 chosen/rejected**：常见的选法是最高分当 chosen、最低分当 rejected；也有人选“最高分 vs 随机一个”，避免差异太大导致学不到细粒度信息。Tulu 3 用多个模型生成回答，再用 GPT-4 按多个维度打分构造。
- **难负例**：rejected 和 chosen 很像但有关键错误（事实错误、一步推理错误、违反指令中的一个约束），能让模型学到更精细的区分。可以用强模型对 chosen 做“最小破坏”的修改来构造。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
DPO 推导：KL 约束下的最优策略 `π* ∝ π_ref·exp(r/β)` → 反解 `r = β log(π/π_ref) + β log Z` → 代入 BT，`Z` 消掉 → `−log σ(β Δlog-ratio)`。β 是 KL 强度；梯度权重是隐式奖励排错的程度。问题：off-policy、chosen 概率下降（likelihood displacement）、长度偏差、过拟合。变体：IPO 平方损失、RPO 加 NLL、KTO 非成对、ORPO/SimPO 无 reference、迭代 DPO 用 on-policy 数据。
</div>
