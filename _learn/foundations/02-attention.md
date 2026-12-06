---
title: 注意力机制
dir: foundations
order: 2
node: 注意力机制
topics: [attention, attention-deep]
cover: /images/learn/foundations/sdpa.svg
lead: 注意力是 Transformer 唯一让 token 之间交换信息的地方。这一篇从一行公式出发，讲到多头、KV 头共享、MLA、线性与稀疏注意力，最后讲 FlashAttention 为什么快。
goals:
  - 手推缩放点积注意力，说清 √d_k、mask 和数值稳定 softmax 各自在防什么。
  - 比较 MHA、MQA、GQA、MLA 的 KV cache 大小和代价，推导 MLA 的矩阵吸收。
  - 解释 FlashAttention 省的是什么、为什么计算量不变却更快。
sections:
  - {t: "Scaled Dot-Product Attention", id: sdpa}
  - {t: "多头注意力 MHA", id: mha}
  - {t: "KV 头共享", id: kv-share}
  - {t: "MLA（Multi-head Latent Attention）", id: mla}
  - {t: "线性 / 稀疏 / 混合注意力", id: efficient}
  - {t: "FlashAttention", id: flash}
---

## Scaled Dot-Product Attention {#sdpa}

### 公式

$$\mathrm{Attention}(Q,K,V) = \mathrm{softmax}\!\left(\frac{QK^\top}{\sqrt{d_k}} + M\right)V$$

用“检索”来理解：每个 token 用自己的 **query** 去和所有 token 的 **key** 比相似度，相似度经 softmax 变成权重，再用权重把所有 **value** 加起来。Q、K、V 都是同一组隐藏状态乘上不同的投影矩阵得到的。

{% include learn-fig.html src="foundations/sdpa" cap="<b>形状要背熟。</b>Q 是 n×d_k，分数矩阵是 n×n，输出是 n×d_v。n×n 那一步决定了 O(n²) 的计算和显存。" %}

### 缩放因子 √d_k

假设 q、k 的每一维独立、均值 0、方差 1，那么 `q·k = Σ q_i k_i` 是 `d_k` 个方差为 1 的项相加，**方差是 `d_k`**。`d_k = 128` 时点积的标准差约 11，softmax 的输入差距动辄几十，输出几乎是 one-hot。

one-hot 的 softmax 有两个问题：只关注一个位置，表达受限；更要命的是梯度。softmax 的雅可比是 `diag(p) − ppᵀ`，当 p 接近 one-hot 时整个矩阵接近 0，梯度消失，训练初期学不动。除以 `√d_k` 把方差拉回 1，问题就解决了。

{% include learn-fig.html src="foundations/softmax-scale" cap="<b>同一组 logits 放大 8 倍后，softmax 变成接近 one-hot。</b>非最大项拿不到梯度。" %}

### mask 的三种用途

mask `M` 是加在分数上的矩阵，可见位置为 0，不可见位置为 `−∞`（实现上用很大的负数），softmax 后权重为 0。

- **padding mask**：batch 里短序列补齐的位置不该被注意到。
- **因果 mask**：位置 i 只能看 `j ≤ i`，让训练时所有位置能并行算、又不偷看答案。
- **文档内 mask**：预训练常把多篇短文档拼成一条长序列（packing）。如果不加限制，后一篇文档会注意到前一篇，学到虚假的关联。做法是让 mask 变成块对角的因果矩阵，或者直接用 FlashAttention 的变长接口按 `cu_seqlens` 切开。

### softmax 的数值稳定

`exp(z)` 在 z 很大时会溢出。标准做法是减去最大值：`softmax(z) = exp(z − max z) / Σ exp(z − max z)`，结果不变，指数最大为 1。

更进一步的是 **online softmax**：流式地读 z，一边维护当前最大值 `m` 和归一化分母 `ℓ`。遇到新的一块分数时：

```text
m_new = max(m, max(z_block))
ℓ_new = ℓ · exp(m − m_new) + Σ exp(z_block − m_new)
```

旧的累积量乘上 `exp(m − m_new)` 校正一下即可。这让 softmax 可以分块计算，是 FlashAttention 的数学基础。

## 多头注意力 MHA {#mha}

### 多个子空间并行

把 `d` 维切成 `h` 份，每份 `head_dim = d / h`，每个头独立做一次注意力，最后拼起来过一个输出投影 `W_O`。参数量和单头大注意力相同，计算量也基本相同。

为什么要切？单个头的 softmax 只能产生一种“注意力分布”，一个 token 往往需要同时关注多种关系：上一个词、句子主语、对应的括号。多头让模型能在不同子空间里同时做多种检索。

### 多头的作用与冗余

可视化研究发现，不同的头确实学到了不同模式：有的头专门看前一个位置（previous-token head），有的做“复制前文中出现过的模式”（induction head，ICL 的重要来源），有的跟踪语法依存。同时也有大量冗余：Michel et al. (2019) 发现训练好的模型可以剪掉很多头而几乎不掉点。

头数和 head_dim 的选择是权衡：head_dim 太小（如 32）每个头的表达力弱，太大则头数少。现在主流 head_dim 是 64 或 128，128 对 GPU 的 tensor core 和 FlashAttention 最友好。

## KV 头共享 {#kv-share}

推理时每个 token 要缓存每层每个头的 K 和 V。对 MHA 来说，每 token 的 KV cache 是 `2 × L × h × d_h × 字节数`，长上下文、大 batch 时它会成为显存和带宽的头号负担。KV 头共享就是为此而生。

{% include learn-fig.html src="foundations/kv-sharing" cap="<b>Q 头数不变，KV 头数从 8 → 2 → 1。</b>KV cache 按 h / h_kv 缩小。" %}

### MQA：所有 Q 头共享 1 组 KV

Shazeer (2019) 提出。KV cache 缩小 `h` 倍，解码速度大幅提升。缺点是质量有损失，训练也更不稳定，因为所有头被迫用同一套 key 去检索。

### GQA：分组共享

把 `h` 个 Q 头分成 `g` 组，每组共享一组 KV，`n_kv_heads = g`。`g = h` 就是 MHA，`g = 1` 就是 MQA。Llama 2-70B 用 64 个 Q 头、8 个 KV 头，KV cache 缩小 8 倍，质量接近 MHA。

GQA 论文还给了一个省钱的办法：已有 MHA checkpoint 可以把同组的 K、V 头**取均值**合并成一个，再用原训练量的约 5% 继续训练（uptrain），就能得到质量接近的 GQA 模型。

### 缩减比例

KV cache 缩减比例 = `n_heads / n_kv_heads`。注意 GQA 只省 KV，不省计算：每个 Q 头仍要和全部历史 token 算分数。

## MLA（Multi-head Latent Attention） {#mla}

GQA 是“少存几个头”，MLA 是 DeepSeek-V2 提出的另一条路：“存一个压缩过的东西，用时再还原”。

{% include learn-fig.html src="foundations/mla" cap="<b>MLA 的三件事：</b>低秩压缩只缓存 c_KV；推理时上投影矩阵被吸收；RoPE 单独走一小段 k_R。" %}

### KV 联合低秩压缩

把隐藏状态 `h_t` 先下投影成一个低维 latent：

$$c_{KV} = W_{DKV}\,h_t \quad (d_c = 512)$$

再用两个上投影得到所有头的 K 和 V：`K = W_UK c_KV`，`V = W_UV c_KV`。**只缓存 `c_KV`**，K、V 用时现算。

### Q 也做低秩压缩

Q 同样先压到低维再展开。Q 不用缓存，所以这一步不是为了推理，而是为了训练时减少激活显存。

### 矩阵吸收

如果每次都把 `c_KV` 展开成 128 个头的 K，计算量就上去了。巧妙之处在于矩阵乘法可以重新结合：

$$q^\top k = q^\top (W_{UK}\,c) = (W_{UK}^\top q)^\top c$$

把 `W_UK` 乘进 query 一侧，query 直接和 512 维的 `c_KV` 做点积，根本不用展开 K。同理，输出 `Σ p_j W_UV c_j = W_UV Σ p_j c_j`，`W_UV` 可以和输出投影 `W_O` 合并。推理时 MLA 等价于一个“所有头共享一个 512 维 KV”的 MQA，但每个头的 query 不同。

### Decoupled RoPE

吸收有一个前提：q 和 k 之间不能夹着依赖位置的矩阵。RoPE 恰恰是在 q、k 上乘位置相关的旋转矩阵 `R_m`、`R_n`，`q^T R_m^T R_n W_UK c` 中间的 `R_{n−m}` 随位置变化，没法提前并进 `W_UK`。

DeepSeek 的解法是把位置信息拆出去：额外加一个很小的、所有头共享的 RoPE key `k_R`（64 维），query 也相应拆出一段 RoPE 部分。最终分数是“内容部分（吸收后与 c_KV 点积）+ 位置部分（与 k_R 点积）”。

### 缓存量

每 token 每层缓存 `d_c + d_h^R = 512 + 64 = 576` 个数。对比 128 头、head_dim 128 的 MHA，每层要存 `2 × 128 × 128 = 32768` 个数，MLA 小了约 57 倍，相当于 GQA 只有 2.25 个组，但质量报告上不弱于 MHA。

## 线性 / 稀疏 / 混合注意力 {#efficient}

全注意力的两个痛点：训练计算 `O(n²)`，推理 KV cache 随长度线性增长。下面几类方法从不同角度动刀。

### 线性注意力

把 `softmax(q kᵀ)` 换成核函数 `φ(q) φ(k)ᵀ`，利用结合律：

$$o_t = \frac{\phi(q_t)^\top \sum_{j\le t}\phi(k_j)v_j^\top}{\phi(q_t)^\top\sum_{j\le t}\phi(k_j)}$$

`S_t = Σ φ(k_j) v_jᵀ` 是一个 `d × d` 的矩阵，可以递推更新 `S_t = S_{t−1} + φ(k_t) v_tᵀ`。这就是一个 RNN：推理时状态大小固定，没有 KV cache；训练可以分块并行。RetNet、GLA、Mamba 等 SSM 都可以看作在这个状态上加了衰减或输入相关的门控。

代价是把所有历史压进固定大小的状态，**精确检索和复制**能力差：问“第 3 万个 token 处的电话号码是多少”，固定状态很难记住。

### 滑动窗口注意力

Mistral 7B 每层只看最近 `W = 4096` 个 token。单层看不远，但第 2 层的 token 能看到第 1 层窗口里 token 的信息，层叠后感受野是 `L × W`。KV cache 被限制在 `W` 以内，可以用环形缓冲区实现。

### 稀疏注意力

- **固定模式**：Longformer 的“滑窗 + 少量全局 token”，BigBird 再加随机连接。
- **动态选择**：NSA（DeepSeek）和 MoBA（Kimi）先把 KV 分块，每个 query 用轻量打分选出 top-k 块，只在选中的块上做精确注意力。这类方法在 2025 年开始被用于原生训练。

### 混合架构

工业界的主流折中是**混合**：大部分层用线性注意力、SSM 或滑动窗口，少数层（比如每 4–8 层一层）保留全注意力，负责精确检索。Gemma 2/3 的局部-全局交替、Jamba、Qwen3-Next、MiniMax-01 都是这个思路，KV cache 能降到全注意力的几分之一。

## FlashAttention {#flash}

### 动机：注意力是 memory-bound

GPU 的算力增长远快于显存带宽。朴素注意力要把 `n × n` 的分数矩阵写回 HBM、再读出来做 softmax、再写回、再读出来乘 V。对 `n = 8K`，每个头每层就是 6400 万个数的反复搬运。真正的瓶颈是搬数据，不是乘法。

{% include learn-fig.html src="foundations/flash-tiling" cap="<b>把计算挪到 SRAM 里做完。</b>Q 的一块常驻片上，K、V 一块块读进来；分数矩阵只在片上短暂存在，从不写回 HBM。" %}

### 分块 + online softmax + 反向重算

1. **分块（tiling）**：把 Q、K、V 沿序列切成能放进 SRAM 的小块。
2. **online softmax**：每读入一块 K、V，就用上面讲的 `m`、`ℓ` 递推更新输出 O，前面块的贡献按 `exp(m_old − m_new)` 缩放修正。
3. **反向重算**：反向传播需要注意力权重 P。FlashAttention 不存 P，只存每行的 `m` 和 `ℓ`（`O(n)` 大小），反向时重新计算 P。多算一次，但省掉的 HBM 读写更值钱。

结果：显存从 `O(n²)` 降到 `O(n)`，FLOPs 不变甚至略增，墙钟时间快 2–4 倍。**它是精确注意力，不是近似**，这一点面试一定要说清。

### FA2

- 外层循环改为遍历 Q 块，不同 Q 块分给不同线程块，**在序列维并行**，长序列小 batch 时 GPU 也能吃满。
- 减少非矩阵乘运算（缩放、比较）的次数，因为 tensor core 之外的运算慢 16 倍。
- 优化 warp 间的工作划分，减少共享内存通信。

### FA3

针对 Hopper（H100）：用 TMA 异步搬数据、WGMMA 异步矩阵乘；两组 warp ping-pong 调度，一组算 softmax 时另一组做矩阵乘；支持 FP8。H100 上利用率从 FA2 的约 35% 提到 75% 左右。

### 变长序列

`flash_attn_varlen_func` 接收打包后的一维 token 序列和 `cu_seqlens`（每条序列的起止累计长度），保证每条序列只在自己内部做因果注意力。这正是 packing 训练里“文档内 mask”的高效实现，没有 padding 浪费。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
√d_k 防 softmax 饱和；GQA 少存 KV 头，MLA 存低秩 latent 并用矩阵吸收避免展开；FlashAttention 精确、不减 FLOPs，靠分块和 online softmax 消掉 n×n 矩阵的 HBM 读写。
</div>
