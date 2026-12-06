---
title: MoE 混合专家
dir: pretrain
order: 5
node: MoE
topics: [moe]
cover: /images/learn/pretrain/moe-router.svg
lead: MoE 让模型“总参数很大、每个 token 只用一小部分”，用稀疏激活换取更大的容量。它的难点不在结构，而在怎么让专家被均匀地用起来、怎么在多卡上高效通信、怎么部署。
goals:
  - 画出 MoE 层的结构，说清 router、top-k、门控、细粒度专家和共享专家。
  - 写出辅助损失公式，解释 DeepSeek-V3 的无辅助损失均衡，知道容量因子和 token dropping。
  - 说出 MoE 训练和推理各自的典型问题与对策，以及 upcycling 的做法。
sections:
  - {t: "结构", id: structure}
  - {t: "负载均衡", id: balance}
  - {t: "训练问题", id: training}
  - {t: "推理问题：总参数显存大、小 batch 利用率低、专家卸载与预取", id: inference}
  - {t: "稀疏上采样（upcycling）：用稠密模型初始化 MoE", id: upcycling}
---

## 结构 {#structure}

### router、top-k 与门控

MoE 层替换 Transformer 的 FFN。它包含 `E` 个专家（每个都是一个小 FFN）和一个路由器：

1. 路由器是一个线性层 `W_r`（`d × E`），给每个专家打分：`s = h · W_r`；
2. 用 softmax（或 sigmoid）把分数变成概率；
3. 选出分数最高的 **top-k** 个专家；
4. 输出是这 k 个专家输出的加权和，权重是它们的门控概率（通常在 top-k 内重新归一化）：

$$y = \sum_{i\in \text{TopK}(s)} g_i\, E_i(h)$$

{% include learn-fig.html src="pretrain/moe-router" cap="<b>一个 MoE 层。</b>router 选出 top-k 个路由专家，再加上一个每个 token 都过的共享专家。" %}

每个 token 只计算 k 个专家，计算量约等于一个 k 倍大小专家的稠密 FFN，但参数量是 E 个专家之和。DeepSeek-V3 的路由用 sigmoid 而不是 softmax，每个专家的分数相互独立。

### 粗粒度 vs 细粒度

- **粗粒度**：专家少、每个大。Switch Transformer 每 token 只选 1 个（top-1），Mixtral 是 8 选 2。
- **细粒度**（DeepSeekMoE）：把一个大专家切成 m 个小专家（中间维缩小 m 倍），同时激活 m 倍数量的专家，计算量不变。好处是组合数大幅增加：从 8 选 2（28 种）变成 64 选 8（约 44 亿种），专家能更专门化。DeepSeek-V3 有 256 个路由专家、每 token 选 8 个。

### 共享专家、放置位置、首层稠密

- **共享专家**：1 个（或几个）专家每个 token 都会经过，学习通用知识；路由专家就不必各自重复学这些，能更专注于差异化的知识。DeepSeekMoE 和 Qwen2-MoE 采用，Qwen3-MoE 去掉了共享专家。
- **放置位置**：早期 GShard、Switch 每隔一层放一个 MoE 层；现在主流是每层都是 MoE。
- **首层稠密**：DeepSeek-V3 的前 3 层用稠密 FFN。原因是浅层的负载均衡特别难收敛，而浅层的表示还比较通用，用 MoE 收益不大。

### 2026：更稀疏、更大

- **更高的稀疏度**：Qwen3-Next 80B-A3B 有 512 个专家，每个 token 只激活 10 个路由专家和 1 个共享专家，激活参数约 3B，占总参数不到 4%。更稀疏意味着同样的激活计算可以放下更多知识，但对负载均衡和专家并行的通信要求更高。
- **更大的总参数**：DeepSeek-V4-Pro 达到 1.6T 总参数、49B 激活参数。
- **前几层用 hash 路由**：DeepSeek-V4 在前几层按 token ID 的哈希固定分配专家，不使用学习的路由器。浅层的表示主要由 token 本身决定，学习路由的收益不大，固定路由还天然均衡、没有路由开销。

## 负载均衡 {#balance}

如果不加约束，router 很快会偏向少数几个专家：被选得多的专家训练得更好，于是更容易被选中，形成正反馈。其他专家几乎不被使用，相当于浪费了参数；在专家并行时还会让某几张卡过载、其他卡空等。

### 辅助损失

Switch Transformer 的负载均衡损失：

$$\mathcal L_{\text{aux}} = \alpha \cdot E \cdot \sum_{i=1}^{E} f_i \cdot P_i$$

- `f_i`：这个 batch 中被路由到专家 i 的 token 比例（实际负载，不可导）；
- `P_i`：所有 token 对专家 i 的平均路由概率（可导）；
- 均匀分布时 `f_i = P_i = 1/E`，损失取最小值 `α`。

梯度通过 `P_i` 传回 router：负载高的专家，`P_i` 被压低。`α` 通常取 0.01 左右。**序列级辅助损失**在每条序列内部计算，防止单条序列内的极端不均衡（DeepSeek-V3 保留了一个极小权重的序列级损失作为补充）。

问题：辅助损失和语言建模损失目标冲突，`α` 大了会损害模型效果，小了又均衡不了。

### 无辅助损失偏置更新

DeepSeek-V3 的做法：给每个专家一个偏置 `b_i`，**只用于选专家，不用于门控加权**：

- 选 top-k 时用 `s_i + b_i`；
- 加权时仍用原始的 `s_i`；
- 每步训练后，统计每个专家的负载，过载的专家 `b_i −= γ`，欠载的 `b_i += γ`。

{% include learn-fig.html src="pretrain/moe-balance" cap="<b>用偏置调路由。</b>偏置只改变“谁被选中”，不进入损失，因此不会干扰主任务的梯度。" %}

因为偏置不进入损失函数，主任务的梯度完全不受影响。DeepSeek 报告这种方法在均衡度和效果上都优于辅助损失。

### 容量因子、token dropping、router z-loss、噪声 top-k

- **容量因子**：为了让每个专家的计算形状固定（方便并行），给每个专家设一个容量上限 = `容量因子 × (token 数 × k / E)`。容量因子通常 1.0–1.25。
- **token dropping**：超出容量的 token 被丢弃，不经过任何专家，只走残差连接。丢得太多会损害效果。现代实现（MegaBlocks 的 dropless MoE、DeepSeek-V3）倾向于不丢 token，用变长的分组矩阵乘处理不均衡。
- **router z-loss**（ST-MoE）：惩罚 router logits 的大小 `(log Σ exp(s_i))²`，防止 router logits 过大导致数值不稳定。
- **噪声 top-k**（Shazeer 2017）：在 router 分数上加可学习的高斯噪声再选 top-k，增加探索，让冷门专家也有机会被选中。

### Expert choice 路由

反过来：不是 token 选专家，而是**每个专家选它最想要的 top-C 个 token**（Zhou et al. 2022）。每个专家的负载天然完全均衡。缺点是有的 token 可能没被任何专家选中、有的被很多专家选中；而且一个专家要看完整个 batch 才能决定选谁，在自回归生成时会“看到未来”，不适合 decoder-only 的推理，所以主要用于编码器或训练场景。

## 训练问题 {#training}

### 路由坍缩、专家同质化、训练不稳定

- **路由坍缩**：上面说的正反馈，少数专家吃掉大部分 token。
- **专家同质化**：各专家学到相似的东西，没有分工。细粒度专家和共享专家都是为了缓解这个问题。
- **训练不稳定**：router 的 softmax 对 logits 很敏感，路由的离散选择会造成梯度突变。ST-MoE 用 router z-loss、对 router 使用 FP32 计算来稳定训练。

### 专家并行通信与负载不均

专家多到一张卡放不下时，用**专家并行**（EP）：不同的专家放在不同的卡上。每个 MoE 层需要两次 **all-to-all** 通信：先把每个 token 发到它所选专家所在的卡（dispatch），算完再发回来（combine）。

- all-to-all 的通信量很大，跨节点时尤其慢。DeepSeek-V3 限制每个 token 最多路由到 4 个节点（node-limited routing），并让通信和计算重叠（DualPipe）。
- 负载不均时，最忙的那张卡决定了这一层的耗时，其他卡都在等。这是负载均衡在系统层面的意义。

### 微调 MoE

MoE 模型微调比稠密模型更容易**过拟合**：总参数大、每个专家看到的数据更少。ST-MoE 发现 MoE 在小数据集上微调时，冻结专家只训其他部分、或者用更高的 dropout 效果更好。另一个问题是**路由漂移**：微调数据分布与预训练不同，router 可能把 token 重新分配，破坏预训练时形成的专家分工。常见做法是冻结 router 或给 router 用较小的学习率。

## 推理问题 {#inference}

- **总参数显存大**：Mixtral 8×7B 每 token 只用 13B，但 47B 参数都得放在显存里。DeepSeek-V3 的 671B 需要多机部署。
- **小 batch 利用率低**：batch 小时，每个专家只分到几个 token，矩阵乘变成“又瘦又小”的 GEMV，计算单元吃不满，主要时间花在读权重上（memory-bound）。而且每个 token 都需要不同专家的权重，batch 里 token 越多，被读到的专家就越多。只有大 batch、高并发时，MoE 的计算效率优势才能发挥出来。这也是为什么 MoE 推理通常配合大规模专家并行（DeepSeek 的推理部署每个 GPU 只放少量专家）。
- **专家卸载与预取**：在显存有限的设备（单卡、端侧）上，可以把专家放在 CPU 内存或 SSD，用到时再加载。为了掩盖加载延迟，可以根据前一层的路由结果或一个轻量预测器**提前预取**下一层可能用到的专家。

## 稀疏上采样（upcycling） {#upcycling}

从头训练 MoE 很贵。**Sparse Upcycling**（Komatsuzaki et al. 2022）用已有的稠密模型初始化 MoE：

1. 把稠密模型每层的 FFN 复制 E 份，作为 E 个专家的初始权重；
2. router 随机初始化；
3. 注意力层、embedding 等直接沿用；
4. 继续训练。

刚开始所有专家完全相同，靠 router 的随机性和训练逐渐分化。它比从头训练 MoE 节省大量算力，比继续训练稠密模型效果更好。Qwen1.5-MoE-A2.7B 就是从 Qwen-1.8B 上采样得到的。对于细粒度专家，可以把稠密 FFN 的中间维切分成多份，作为多个小专家的初始化。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
MoE = router 选 top-k 个专家加权求和，替换 FFN；细粒度 + 共享专家让分工更清晰。负载均衡：辅助损失 α·E·Σf_i·P_i（与主任务冲突），DeepSeek-V3 用只影响选择的偏置。训练难点是均衡、all-to-all 通信、稳定性；推理难点是总参数显存大、小 batch 利用率低。
</div>
