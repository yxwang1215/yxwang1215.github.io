---
title: RLHF 与 PPO
dir: posttrain
order: 5
node: RLHF 与 PPO
topics: [rlhf]
cover: /images/learn/posttrain/ppo-models.svg
lead: PPO 是 RLHF 的经典算法，也是理解 GRPO、DAPO 等后续方法的基础。这一篇从策略梯度讲起，推到 GAE 和 PPO 的 clip 目标，再落到 LLM 场景：动作是什么、奖励在哪、四个模型怎么摆。
goals:
  - 从策略梯度定理推出 REINFORCE，解释基线、优势和 GAE 的 λ。
  - 写出 PPO 的完整损失（clip 目标、价值损失、熵）和逐 token 的 KL 惩罚。
  - 说出 PPO 训练的常用技巧和 RLHF 的典型失败模式。
sections:
  - {t: "RL 基础", id: basics}
  - {t: "PPO", id: ppo}
  - {t: "LLM 中的 MDP 建模：状态 = prompt + 已生成 token，动作 = 下一个 token，奖励仅在末尾（加 KL）", id: mdp}
  - {t: "失败模式：reward hacking、模式坍缩、长度膨胀、训练不稳定", id: failure}
---

## RL 基础 {#basics}

### MDP、策略梯度定理、REINFORCE

强化学习的设定是马尔可夫决策过程（MDP）：状态 `s`、动作 `a`、转移 `P(s'|s,a)`、奖励 `r`。策略 `π_θ(a|s)` 的目标是最大化期望回报 `J(θ) = E_τ[R(τ)]`。

**策略梯度定理**：利用 `∇π = π·∇log π`（log-derivative trick），

$$\nabla_\theta J(\theta) = \mathbb E_{\tau\sim\pi_\theta}\Big[\sum_t \nabla_\theta \log \pi_\theta(a_t\mid s_t)\cdot G_t\Big]$$

`G_t` 是从 t 开始的累计回报。环境转移概率不依赖 θ，在求梯度时消掉了，所以不需要环境模型。

**REINFORCE** 就是用采样的轨迹直接估计上式：采样 → 算回报 → 把 `log π(a_t|s_t)·G_t` 当作损失的负号去做梯度上升。直觉：回报高的动作，提升它的概率；回报低的，降低它的概率。

### 基线减方差

`G_t` 的方差很大。减去一个只依赖状态的基线 `b(s_t)` 不改变梯度的期望（因为 `E_a[∇log π(a|s)] = 0`），却能大幅降低方差：

$$\nabla J = \mathbb E\big[\nabla\log\pi(a_t\mid s_t)\,(G_t - b(s_t))\big]$$

最自然的基线是状态价值 `V(s_t)`。没有基线时，即使所有回答都得正分，模型也会把它们的概率全部推高，只是推高的程度不同；有了基线，只有“比平均好”的回答才被鼓励。

### 价值函数、优势函数、TD 误差、GAE

- 状态价值 `V(s) = E[G_t | s_t = s]`；动作价值 `Q(s,a) = E[G_t | s_t = s, a_t = a]`；
- **优势** `A(s,a) = Q(s,a) − V(s)`：这个动作比该状态下的平均水平好多少；
- **TD 误差** `δ_t = r_t + γV(s_{t+1}) − V(s_t)`：一步的优势估计，方差低但依赖 V 的准确性（有偏差）。

**GAE**（Generalized Advantage Estimation）把多步 TD 误差做指数加权：

$$\hat A_t = \sum_{l=0}^{\infty}(\gamma\lambda)^l\,\delta_{t+l}$$

- `λ = 0`：`Â_t = δ_t`，只看一步，偏差大、方差小；
- `λ = 1`：`Â_t = G_t − V(s_t)`，就是蒙特卡洛回报减基线，无偏但方差大。

实现时从后往前递推：`Â_t = δ_t + γλ·Â_{t+1}`。LLM 的 RLHF 中通常取 `γ = 1`、`λ = 0.95` 左右。

### on-policy vs off-policy；重要性采样

- **on-policy**：用当前策略采样的数据更新当前策略。REINFORCE 是严格 on-policy 的，数据用一次就作废。
- **off-policy**：用旧策略（或其他策略）的数据更新。需要用**重要性采样**修正分布差异：

$$\mathbb E_{a\sim\pi_\theta}[f(a)] = \mathbb E_{a\sim\pi_{old}}\Big[\frac{\pi_\theta(a)}{\pi_{old}(a)}f(a)\Big]$$

PPO 介于两者之间：用旧策略采一批数据，在这批数据上做多个 epoch 的更新。比率 `ρ = π_θ/π_old` 偏离 1 越多，估计方差越大，所以要限制它。

## PPO {#ppo}

{% include learn-fig.html src="posttrain/ppo-clip" cap="<b>PPO 的 clip 目标。</b>优势为正时，比率超过 1+ε 后目标不再增加；优势为负时，比率低于 1−ε 后不再增加。两种情况下“走过头”都没有梯度。" %}

### clip 目标、价值损失、熵奖励

TRPO 用 KL 约束保证每次更新不离旧策略太远，但要算二阶信息，实现复杂。PPO 用一个简单的裁剪代替：

$$L^{clip} = \mathbb E_t\Big[\min\big(\rho_t \hat A_t,\ \text{clip}(\rho_t, 1-\epsilon, 1+\epsilon)\,\hat A_t\big)\Big],\quad \rho_t = \frac{\pi_\theta(a_t\mid s_t)}{\pi_{old}(a_t\mid s_t)}$$

`min` 的作用：取“未裁剪”和“裁剪”中较悲观的那个。**只在对自己有利的方向上裁剪**：优势为正时不让概率涨太多，优势为负时不让概率降太多；如果更新方向是错的（比如优势为正但比率已经小于 1），则不裁剪，保留完整梯度把它拉回来。`ε` 一般取 0.2。

完整的损失还包括：

$$L = -L^{clip} + c_1 \cdot \mathbb E\big[(V_\phi(s_t) - \hat R_t)^2\big] - c_2 \cdot \mathbb E\big[H(\pi_\theta(\cdot\mid s_t))\big]$$

- 价值损失：让 critic 拟合回报目标 `R̂_t = Â_t + V_old(s_t)`；
- 熵奖励：鼓励探索。LLM 场景下常常设为 0，因为词表很大，熵项容易让输出变得混乱。

### KL 惩罚与自适应 KL 系数

RLHF 中最重要的约束是不让策略离 SFT 模型（reference）太远，否则会钻 RM 的空子。InstructGPT 把 KL 惩罚直接放进奖励：

$$r_t = -\beta\log\frac{\pi_\theta(a_t\mid s_t)}{\pi_{ref}(a_t\mid s_t)} + \mathbb 1[t = T]\cdot r_{RM}(x, y)$$

**自适应 KL**：设定一个目标 KL 值，实际 KL 高于目标就增大 β，低于目标就减小 β，类似一个比例控制器。

### 四个模型：actor、critic、reference、reward

{% include learn-fig.html src="posttrain/ppo-models" cap="<b>RLHF-PPO 的四个模型。</b>actor 和 critic 需要训练，reference 和 reward 只做前向。" %}

| 模型 | 作用 | 训练 | 初始化 |
|:---|:---|:---|:---|
| actor（策略） | 生成回答 | 是 | SFT 模型 |
| critic（价值） | 估计每个 token 位置的价值 V | 是 | RM（或 SFT 模型）+ 标量头 |
| reference | 计算 KL 惩罚 | 否 | SFT 模型 |
| reward | 给完整回答打分 | 否 | 训练好的 RM |

显存和调度的压力很大：70B 规模下四份权重，actor 和 critic 还要存梯度和优化器状态。常见优化：reference 和 reward 卸载到 CPU 或单独的卡上；actor 和 reference 共享主干只加 LoRA；用 vLLM 等推理引擎做生成。GRPO 去掉 critic 的一大动机就是省掉这一份训练开销。

### 训练技巧

- **奖励白化 / 归一化**：对 RM 分数减均值除标准差（或用滑动统计），防止尺度漂移；
- **优势归一化**：在一个 batch 内把优势标准化到均值 0、方差 1；
- **价值裁剪**：critic 的新预测也限制在 `V_old ± ε` 内，防止 critic 一步变化太大；
- **mini-batch 多 epoch**：一批 rollout 切成多个 mini-batch，训练 1–4 个 epoch，提高样本利用率；
- 其他：critic 先单独预热若干步；奖励裁剪到固定范围；梯度裁剪。

## LLM 中的 MDP 建模 {#mdp}

{% include learn-fig.html src="posttrain/token-reward" cap="<b>逐 token 的奖励。</b>每个 token 都有一个负的 KL 项，只有最后一个 token 加上 RM 分数。GAE 把末尾的奖励传回前面的每一步。" %}

把 LLM 生成看成一个 MDP：

- **状态** `s_t`：prompt 加上已经生成的 token `(x, y_{<t})`；
- **动作** `a_t`：下一个 token `y_t`，动作空间是整个词表；
- **转移**：确定性的，把 `y_t` 拼到序列末尾；
- **奖励**：RM 只在序列结束时给一个分数，中间每个 token 只有 KL 惩罚；
- **episode**：生成到 EOS 或达到最大长度。

和游戏、机器人上的 RL 相比，这个 MDP 有几个特点：转移是确定的；动作空间巨大（十万级）；奖励极度稀疏；策略的初始化很好（SFT 模型），不需要从零探索。这也是为什么后来的方法可以简化 PPO：既然转移确定、只有末尾奖励，可以把整条回答当作一个“动作”来看，用多个采样之间的比较代替 critic。

## 失败模式 {#failure}

| 失败模式 | 表现 | 原因 | 对策 |
|:---|:---|:---|:---|
| **reward hacking** | RM 分持续上涨，人评下降；出现讨好、堆格式、自信地胡说 | 策略找到了 RM 的漏洞 | 加大 KL；RM 集成；用新数据重训 RM；人工抽检；早停 |
| **模式坍缩** | 不同 prompt 下回答高度雷同，多样性消失 | RL 倾向于把概率集中到少数高分模式上；反向 KL 本身是 mode-seeking 的 | 保留 KL 约束；熵正则；提高采样温度 |
| **长度膨胀** | 回答越来越长，信息量不增加 | RM 有长度偏差 | 长度惩罚；RM 去长度偏差；长度控制的评测 |
| **训练不稳定** | KL 暴涨、价值损失发散、奖励突然崩掉 | 学习率大、critic 不准、比率偏离太多、训推 logprob 不一致 | 更小的学习率和 clip；critic 预热；优势归一化；监控 KL 和裁剪比例 |

日常需要监控的指标：平均奖励、KL（相对 reference）、策略熵、回答长度、clip 比例（被裁剪的 token 占比）、critic 的解释方差。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
策略梯度 `∇J = E[∇log π · A]`，减基线降方差；GAE 用 λ 在 TD（低方差有偏）和 MC（无偏高方差）之间折中。PPO 目标 `min(ρA, clip(ρ,1±ε)A)`，只在有利方向上限制更新幅度；加价值损失和（可选）熵项。RLHF 中每 token 奖励为 `−β·log(π/π_ref)`，末尾加 RM 分。四个模型：actor、critic 训练，reference、reward 冻结。失败模式：reward hacking、模式坍缩、长度膨胀、不稳定。
</div>
