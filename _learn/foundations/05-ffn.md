---
title: FFN 与激活函数
dir: foundations
order: 5
node: FFN 与激活函数
topics: [blocks]
cover: /images/learn/foundations/swiglu.svg
lead: FFN 占了大模型约三分之二的参数，是模型存知识的地方。这一篇讲激活函数从 ReLU 到 SwiGLU 的演变、8d/3 这个奇怪数字从哪来，以及“FFN 是键值记忆”这个解释。
goals:
  - 画出 SwiGLU FFN 的结构，说清门控相对普通激活好在哪。
  - 推出 SwiGLU 中间维取 8d/3 的原因。
  - 用键值记忆的视角解释 FFN 的作用，并知道它和 MoE 的关系。
sections:
  - {t: "ReLU → GeLU → SwiGLU / GeGLU", id: act}
  - {t: "SwiGLU 中间维 8d/3 的由来（保持参数量）", id: dff}
  - {t: "FFN 作为“键值记忆”的解释（知识存储）", id: memory}
  - {t: "MoE 替换 FFN（见预训练 · MoE）", id: moe}
---

FFN（前馈网络）在每个 token 位置上独立工作：把 `d` 维向量升到更高维，过一个非线性，再降回 `d` 维。注意力负责 token 之间搬信息，FFN 负责对搬来的信息做加工。

## 激活函数的演变 {#act}

{% include learn-fig.html src="foundations/activations" cap="<b>从硬截断到平滑门控。</b>GeLU 和 SiLU 在 0 附近平滑，负半轴有一个小“凹陷”，处处可导。" %}

### ReLU

`ReLU(x) = max(0, x)`。简单、快，但有两个毛病：在 0 点不可导；负半轴梯度为 0，一个神经元一旦总是输出负数就再也学不动（dead ReLU）。

### GeLU

`GeLU(x) = x · Φ(x)`，`Φ` 是标准正态的累积分布函数。可以理解为“按 x 有多大来决定保留多少 x”：x 很大时几乎全保留，x 很负时几乎全丢掉，中间平滑过渡。BERT、GPT-2/3 都用它。

### SiLU（Swish）

`SiLU(x) = x · σ(x)`，`σ` 是 sigmoid。形状和 GeLU 很接近，计算更简单。

### GLU 家族：SwiGLU / GeGLU

Shazeer (2020) 的 GLU 变体把 FFN 的第一层拆成**两路**：一路过激活函数当“门”，一路直接线性投影当“内容”，两路逐元素相乘：

$$\mathrm{FFN}_{\text{SwiGLU}}(x) = W_2\big(\mathrm{SiLU}(W_1x)\odot W_3x\big)$$

用 GeLU 当门就是 GeGLU（Gemma）。

{% include learn-fig.html src="foundations/swiglu" cap="<b>SwiGLU：三个矩阵。</b>W₁ 产生门，W₃ 产生内容，相乘后由 W₂ 投回 d 维。" %}

**为什么门控更好？** 普通 FFN 每个中间神经元的输出是 `act(w·x)`，只有一个方向决定开关和大小。门控把“开不开”和“输出什么”交给两组不同的权重，表达能力更强，而且乘法引入了二阶交互。实验上同等参数量下困惑度稳定更低。Shazeer 的论文对此的解释只有一句：“我们不解释为什么有效，把它归功于神的恩典。”面试时说“门控带来更灵活的特征选择，实验一致更好”就够了。

## 中间维 8d/3 的由来 {#dff}

经典 FFN 是两个矩阵，中间维 `4d`：参数 `2 × d × 4d = 8d²`。

SwiGLU 有三个矩阵（`W_1`、`W_3` 各 `d × d_ff`，`W_2` 是 `d_ff × d`），参数 `3·d·d_ff`。要让参数量与经典 FFN 相同：

$$3\,d\,d_{ff} = 8d^2 \Rightarrow d_{ff} = \tfrac{8}{3}d$$

实际会向上取整到 128 或 256 的倍数，方便矩阵乘的分块和张量并行切分。例如 Llama-7B，`d = 4096`，`8d/3 ≈ 10923`，取整到 256 的倍数得到 **11008**。后来很多模型把 FFN 放得更宽（Llama 3-8B 的 `d_ff = 14336 = 3.5d`），这时就不再追求参数量对齐了。

## FFN 作为键值记忆 {#memory}

Geva et al. (2021) 提出一个很直观的解释：把 FFN 写成

$$\mathrm{FFN}(x) = \sum_{i=1}^{d_{ff}} f(k_i \cdot x)\, v_i$$

其中 `k_i` 是第一层权重的第 i 行，`v_i` 是第二层权重的第 i 列。那么：

- 每个 `k_i` 是一把**键**，检测输入里是否出现某种模式；
- `f(k_i·x)` 是匹配程度；
- 匹配上了，就把对应的**值** `v_i` 加到输出里。

一个 FFN 就像一个有 `d_ff` 个条目的软查找表。他们发现低层的键常对应浅层模式（某个 n-gram），高层的键对应语义模式；值向量投到词表上，往往提高的是“该模式之后可能出现的词”的概率。

这个视角有实际用途：

- **知识编辑**：ROME、MEMIT 找到存放某条事实（如“埃菲尔铁塔在巴黎”）的中层 FFN，直接改写对应的键值对。
- **解释参数分布**：FFN 占约 2/3 的参数，正好是“知识容量”所在，所以扩大模型容量的主要手段（MoE）也落在 FFN 上。

## MoE 替换 FFN {#moe}

既然 FFN 是一个大查找表，而每个 token 只需要其中一小部分知识，那就把它拆成很多个小 FFN（专家），每个 token 只激活其中几个。这就是 Mixture of Experts：总参数大、每 token 计算量小。

MoE 的路由、负载均衡、细粒度专家、共享专家等细节，在预训练方向的 MoE 篇里详细展开。这里只需要记住它的位置：**MoE 层替换的是 FFN，注意力层保持稠密。**

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
SwiGLU = 两路投影，一路过 SiLU 作门，逐元素相乘；三个矩阵，中间维 8d/3 是为了与 4d 的两矩阵 FFN 参数相同。FFN 可以看成键值记忆，存放事实知识；MoE 就是把它拆成多个专家稀疏激活。
</div>
