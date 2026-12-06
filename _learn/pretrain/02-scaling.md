---
title: Scaling Law
dir: pretrain
order: 2
node: Scaling Law
topics: [scaling]
cover: /images/learn/pretrain/isoflop.svg
lead: Scaling law 说的是：loss 随参数量、数据量、算力按幂律平滑下降。它让人可以在小模型上做实验，再预测大模型的结果。这一篇讲 Kaplan 和 Chinchilla 的分歧、为什么现在都在“过训练”、数据不够时怎么办，以及怎么用它做决策。
goals:
  - 写出 Kaplan 与 Chinchilla 的结论，说清二者分歧的原因。
  - 解释推理最优与训练最优的区别，为什么 8B 模型要训 15T token。
  - 了解数据受限、超参随规模变化、“涌现”争论这几个延伸话题。
  - 会用小规模实验外推来做决策，并知道外推的风险。
sections:
  - {t: "Kaplan（2020）：L(N, D, C) 幂律；N ∝ C^0.73", id: kaplan}
  - {t: "Chinchilla（2022）：N、D 等比例增长，约 20 token/参数；三种拟合方法", id: chinchilla}
  - {t: "推理最优 vs 训练最优：为什么过训练小模型", id: inference-optimal}
  - {t: "数据受限的 scaling（重复数据的有效 token 数）", id: data-constrained}
  - {t: "超参的 scaling：最优学习率、batch size 随规模的变化（critical batch size）", id: hparams}
  - {t: "下游指标的“涌现”与平滑指标的争论", id: emergence}
  - {t: "用 scaling law 做决策：小规模实验外推大模型 loss", id: decision}
---

## Kaplan（2020） {#kaplan}

OpenAI 的 Kaplan et al. 在 2020 年系统测量了语言模型 loss 与三个量的关系：非 embedding 参数量 `N`、训练 token 数 `D`、训练算力 `C`。核心发现是：当其他两个量不是瓶颈时，loss 与每个量都呈**幂律**：

$$L(N) \approx \Big(\frac{N_c}{N}\Big)^{\alpha_N},\quad L(D) \approx \Big(\frac{D_c}{D}\Big)^{\alpha_D},\quad L(C)\approx\Big(\frac{C_c}{C}\Big)^{\alpha_C}$$

指数都很小（`α_N ≈ 0.076`，`α_D ≈ 0.095`），意思是每把规模扩大 10 倍，loss 降低一个固定比例。在对数坐标上就是一条直线。

他们还给出了一个影响深远的结论：**固定算力预算时，大部分算力应该给模型变大**，最优参数量 `N ∝ C^0.73`，数据只需 `D ∝ C^0.27`。GPT-3（175B 只训 300B token）就是在这个指导下设计的。

此外，Kaplan 发现在合理范围内，模型形状（层数和宽度的比例）对 loss 影响很小，主要看总参数量。

## Chinchilla（2022） {#chinchilla}

DeepMind 的 Hoffmann et al. 重新做了实验，结论大不相同：**N 和 D 应该等比例增长**，`N_opt ∝ C^0.5`，`D_opt ∝ C^0.5`，最优比例约为**每参数 20 个 token**。

他们用这个结论训练了 Chinchilla（70B 参数、1.4T token），与 Gopher（280B、300B token）用相同算力，结果 Chinchilla 全面胜出。这说明当时的大模型普遍“训练不足”。

### 三种拟合方法

Chinchilla 用三种独立方法得到了一致的结论，这是它可信的原因：

1. **固定模型大小，变化训练 token**：对每个 N 训练多个不同长度（每次都把学习率调度拉满），取每个算力下 loss 最低的点作为包络线。
2. **isoFLOP 曲线**：固定若干个算力预算，在每个预算下训练不同大小的模型（N 大则 D 小），每条曲线是 U 形，谷底就是该预算下的最优 N。

{% include learn-fig.html src="pretrain/isoflop" cap="<b>isoFLOP 曲线。</b>每条 U 形曲线是一个算力预算，谷底连线给出最优 N 随 C 增长的规律。" %}

3. **参数化拟合**：直接拟合 `L(N, D) = E + A/N^α + B/D^β`，其中 `E` 是不可约损失（文本本身的熵），后两项分别是“模型有限”和“数据有限”造成的损失。然后在 `C = 6ND` 的约束下求最小值。

### 分歧来自哪里

主要原因是 Kaplan 的实验对所有模型使用**相同长度的学习率调度**，没有对每个训练长度单独把 cosine 衰减到终点。训练短的模型在中途就被截停，学习率还没衰减完，loss 被高估，导致“数据多训一点收益小”的错误结论。另外 Kaplan 用的模型更小、统计的是非 embedding 参数，这些也造成了偏差。后来 Epoch AI 重新拟合 Chinchilla 的数据，得到的比例与原文接近。

## 推理最优 vs 训练最优 {#inference-optimal}

Chinchilla 回答的是：**给定训练算力，怎样得到最低的 loss？** 但模型训好之后要服务亿万次请求，推理成本只与 N 有关。

如果一个 8B 模型多训几倍 token 就能达到 Chinchilla 最优 15B 模型的水平，那么多花的训练算力是一次性的，而推理时每次都省一半。对需要大规模部署的模型来说，这笔账很好算。

{% include learn-fig.html src="pretrain/overtrain" cap="<b>token / 参数 比。</b>Chinchilla 最优是 20；Llama 3-8B 已近 1900，小模型更是上万。" %}

另一个原因是 loss 在远超 Chinchilla 点之后**仍在下降**，并没有饱和。Llama 3 报告 8B 和 70B 模型训到 15T token，loss 还在对数线性地下降。所以现在的主流策略是：根据推理预算确定 N，然后用能拿到的所有高质量数据训练，即“过训练”。Sardana et al. (2023) 把推理需求加进优化目标，正式推导了这种“推理最优” scaling。

## 数据受限的 scaling {#data-constrained}

高质量文本是有限的（估计公开的高质量英文网页在几十 T token 量级）。数据用完了，只能重复。Muennighoff et al. (2023) 研究了重复数据的 scaling：

- 重复 **4 个 epoch 以内**，每个重复 token 的价值几乎等于新 token；
- 之后价值指数衰减，重复约 16 次后几乎为零，再多甚至有害；
- 可以把重复数据折算成“有效 token 数”，代入 Chinchilla 式公式，得到数据受限时的最优配置：数据不够时，应该把多余的算力更多地给参数而不是重复。

他们还发现，混入代码数据（相当于扩大了数据池）、放宽过滤阈值，也是缓解数据瓶颈的有效办法。

## 超参的 scaling {#hparams}

不只是 loss，最优超参数也随规模变化：

- **最优学习率随模型变大而减小**。在标准参数化下，宽度翻倍时最优学习率大致要相应降低，所以小模型调好的学习率不能直接用。μP 通过重新参数化让最优学习率与宽度无关（见“训练配方”篇）。
- **最优 batch size 随 loss 降低而增大**。McCandlish et al. (2018) 提出 **critical batch size**：batch 小于它时，加倍 batch 几乎能让训练步数减半（数据并行完美扩展）；超过它之后，加倍 batch 只带来很少的步数节省，等于浪费算力。critical batch size 与梯度噪声尺度有关，训练越往后、loss 越低，梯度噪声相对越大，critical batch size 越大。这就是训练中逐步增大 batch（batch ramp-up）的理论依据。
- DeepSeek LLM 的报告给出了最优学习率和 batch size 随算力变化的幂律拟合，并用它直接设置大模型的超参。

## 下游指标的“涌现”与平滑指标的争论 {#emergence}

Wei et al. (2022) 观察到，某些任务（多位数加法、某些 BIG-Bench 任务）的准确率在模型小于某个规模时接近随机，超过后突然跳升，称为**涌现能力**。这意味着下游能力可能无法从小模型外推。

Schaeffer et al. (2023)《Are Emergent Abilities a Mirage?》反驳说：涌现很大程度上是**指标造成的**。精确匹配这类非线性、不连续的指标，会把平滑提升的 per-token 概率变成“全对或全错”的跳变。比如 5 位数加法，每一位正确率从 80% 提到 95%，整题全对的概率从 33% 跳到 77%。换成连续指标（token 级编辑距离、正确答案的对数概率），曲线就是平滑的。

实践结论：做 scaling 预测时，用**平滑的代理指标**（验证集 loss、正确答案的对数似然）来外推，比直接外推准确率可靠；但也要承认，有些能力在用户感知上确实是“突然可用”的。

## 用 scaling law 做决策 {#decision}

{% include learn-fig.html src="pretrain/scaling-extrapolate" cap="<b>小规模拟合、大规模外推。</b>两种配方在小规模上的斜率不同，可能在大规模上换位；外推越远，误差越大。" %}

Scaling law 最实际的价值是**用小钱回答大问题**：

1. **选配方**：架构改动、数据配比、优化器，各在 4–5 个小规模（如 100M 到 1B）上训练，拟合 loss–算力直线。比较的不只是小规模时谁 loss 低，更要看斜率：斜率大的配方在大规模上可能反超。
2. **定规模**：给定算力预算和推理约束，用拟合出的公式选 N 和 D。
3. **预测最终 loss**：GPT-4 技术报告称，用不到千分之一算力的小模型准确预测了最终模型的 loss。训练过程中如果实际 loss 偏离预测，说明出了问题。

风险：

- 外推跨越的数量级越多，误差越大；
- 某些现象只在大规模出现（训练不稳定、loss spike），小模型上看不到；
- 学习率等超参在不同规模需要分别调好，否则比较的是“调参水平”而不是“配方好坏”。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
Kaplan：N ∝ C^0.73，模型比数据重要；Chinchilla：N、D 各 ∝ C^0.5，约 20 token/参数，分歧来自 Kaplan 没有按训练长度调学习率衰减。现在“过训练”是因为推理成本只看 N，且 loss 仍在下降。数据受限时重复 4 epoch 以内近似新数据。外推用平滑指标。
</div>
