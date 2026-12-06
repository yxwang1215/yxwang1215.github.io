---
title: 位置编码
dir: foundations
order: 3
node: 位置编码
topics: [position]
cover: /images/learn/foundations/rope-rotation.svg
lead: 注意力本身对顺序一无所知，把句子打乱，输出只是跟着重排。位置编码负责告诉模型“谁在前、谁在后、隔了多远”。这一篇从绝对位置讲到 RoPE，再讲怎么把 4K 训练的模型撑到 128K。
goals:
  - 说清绝对位置、相对位置偏置、RoPE 三类方法的思路和外推能力。
  - 推导 RoPE 的相对位置性质，知道 rotate_half 与交错写法的区别。
  - 解释外推为什么失败，并比较 PI、NTK、YaRN、LongRoPE、ABF。
sections:
  - {t: "绝对位置", id: absolute}
  - {t: "相对位置", id: relative}
  - {t: "RoPE", id: rope}
  - {t: "长度外推", id: extrapolation}
---

先确认问题：自注意力是**置换等变**的。对输入做任意重排，`softmax(QKᵀ)V` 的输出只是做同样的重排，内容完全一样。所以“猫追狗”和“狗追猫”在没有位置信息时是同一组表示。位置编码就是要打破这种对称。

## 绝对位置 {#absolute}

### Sinusoidal 与可学习 embedding

原始 Transformer 给每个位置 `pos` 一个固定向量，偶数维用正弦、奇数维用余弦，频率随维度几何递减：

$$PE_{pos,2i} = \sin(pos / 10000^{2i/d}),\quad PE_{pos,2i+1} = \cos(pos / 10000^{2i/d})$$

它直接加到 token embedding 上。BERT、GPT-2 则更简单：位置 embedding 也是一张可学习的表，第 `pos` 行就是位置 `pos` 的向量。

### 缺点：无法外推

可学习表只有训练长度那么多行，第 2049 个位置根本没有向量。Sinusoidal 理论上能算出任意位置，但模型没见过那些向量与内容的组合，实际也外推不好。另外，“加到输入上”的绝对位置要经过多层变换才能间接影响注意力分数，模型对“相距多远”的感知并不直接。

## 相对位置 {#relative}

直觉上，语言里重要的是相对距离（“前一个词”“三句话之前”），而不是绝对编号。相对位置方法直接在注意力分数上加一个只依赖 `i − j` 的偏置。

### T5 relative bias（分桶）

T5 给每个头学一组标量偏置 `b(i − j)`。距离被分进 32 个桶：近距离每个距离一个桶，远距离按对数合并（距离 64 和 70 共用一个桶），超过 128 的都归入最后一个桶。偏置加在 softmax 之前。

### ALiBi（线性偏置）

ALiBi 连学习都省了：偏置直接是 `−m_h · (i − j)`，距离越远扣分越多，每个头的斜率 `m_h` 不同（按 `2^{−8/h}` 的几何序列取），有的头看得近、有的头看得远。

ALiBi 天然有一定外推能力：在 1K 上训练、在 2K 上测试，困惑度不会爆炸，因为远处 token 本来就被压得很低。但这也是它的短板：它强制了“越远越不重要”，长距离精确检索不如 RoPE + 长文训练，所以现在的大模型很少用它。

## RoPE {#rope}

RoPE（Rotary Position Embedding，苏剑林 2021）是现在几乎所有开源大模型的选择。它的想法是：**用绝对位置旋转 q 和 k，让它们的内积只依赖相对位置**。

{% include learn-fig.html src="foundations/rope-rotation" cap="<b>每两维是一个平面。</b>位置 m 的 q 转 mθ，位置 n 的 k 转 nθ；内积只看两者夹角里的 (m−n)θ。" %}

### 复数旋转形式

把 `d` 维的 q 拆成 `d/2` 对，第 `j` 对 `(q_{2j}, q_{2j+1})` 看成一个复数。位置 `m` 处，把它乘以 `e^{i m θ_j}`，也就是在平面里旋转 `m θ_j` 角：

$$\theta_j = \text{base}^{-2j/d},\quad \text{base} = 10000$$

`θ_j` 随 `j` 指数递减：前面的维度转得飞快，后面的维度转得很慢。这和 Sinusoidal 的频率设计一样。

### 相对位置性质与远程衰减

对第 j 对维度，旋转后的内积是：

$$\mathrm{Re}\big[(q e^{im\theta})\,\overline{(k e^{in\theta})}\big] = \mathrm{Re}\big[q\,\bar k\, e^{i(m-n)\theta}\big]$$

`m` 和 `n` 只以 `m − n` 的形式出现。所以 RoPE 是“绝对位置的操作、相对位置的效果”，而且它乘在 q、k 上，不需要改注意力的计算形式，能直接和 FlashAttention、KV cache 配合。

RoPE 还有一个性质叫**远程衰减**：如果 q、k 方向一致，随着 `|m − n|` 增大，各维度的旋转角度互相错开，内积的上界整体呈下降趋势。这给了模型一个“近处更相关”的弱先验，但不像 ALiBi 那样强制。

### 实现：rotate_half vs 交错写法

代码里有两种配对方式：

- **交错（interleaved）**：第 `(0,1)`、`(2,3)`、… 维成对旋转，和论文公式一致（GPT-J、原始 Meta Llama 权重）。
- **rotate_half**：把向量切成前后两半，第 `i` 维和第 `i + d/2` 维成对（GPT-NeoX、Hugging Face 的 Llama 实现）。

```python
def rotate_half(x):
    x1, x2 = x[..., : x.shape[-1] // 2], x[..., x.shape[-1] // 2 :]
    return torch.cat((-x2, x1), dim=-1)

q_rot = q * cos + rotate_half(q) * sin
```

两种写法数学上都是合法的 RoPE，但**不等价**：配对的维度不同，同一套权重换写法结果就错了。Hugging Face 转换 Llama 权重时，会把 `W_Q`、`W_K` 的行重新排列来适配 rotate_half。自己移植模型时，这是最常见的 bug 之一：模型能跑，但输出是乱码。

### 只作用于 q、k；缓存旋转后的 k

V 不参与位置旋转，因为位置只需要影响“看谁”，不需要影响“拿到什么”。推理时，k 在写进 KV cache 之前就旋转好，之后每步只需要旋转新的 q。位置是确定的，所以缓存旋转后的 k 不会出错（除非你要做“改位置”的操作，比如 StreamingLLM 挪动窗口时，需要按缓存内的新位置重新处理）。

### 部分维度 RoPE 与多模态 RoPE

- **partial rotary**：只对 head_dim 的一部分（如 25% 或 50%）做旋转，其余维度不带位置信息，可以专门匹配内容（GPT-NeoX、部分 GLM、Phi 模型）。MLA 的 decoupled RoPE 也可以看成一种极端版本。
- **2D/3D RoPE**：图像 token 有行、列两个坐标，视频还有时间。Qwen2-VL 的 M-RoPE 把旋转维度分成时间、高、宽三段，各自用对应坐标旋转；文本 token 三个坐标相同，退化成普通 RoPE。

## 长度外推 {#extrapolation}

训练长度 4K 的模型，直接喂 32K，困惑度会迅速爆炸。理解原因才能理解所有修复方法。

### 外推失败原因

{% include learn-fig.html src="foundations/rope-freqs" cap="<b>高频维在训练长度内已经转了很多圈，见过所有角度；低频维连一圈都没转完。</b>超出训练长度后，低频维出现从没见过的角度。" %}

1. **低频维度角度超出训练分布。** 以 `base = 10000`、`d = 128` 为例，最低频维度的周期约是 `2π × 10000^{126/128}`，约 5.4 万个位置。4K 训练时它只转过不到 1/10 圈，位置 4097 之后出现的角度模型完全没见过。
2. **注意力熵增大。** 上下文越长，softmax 要分给越多 token，分布越平，模型“注意力涣散”。这也是 YaRN 加温度修正的原因。

### Position Interpolation（PI）

Meta 的 PI 最直接：把位置按比例压缩，`m → m · L / L'`。目标长度 32K、训练长度 4K，就把所有位置除以 8，角度永远落在训练见过的范围里。只需要约 1000 步微调就能恢复效果。

问题是**高频维也被压了 8 倍**，相邻 token 的角度差变得很小，模型分辨“紧挨着的两个词”的能力下降。

{% include learn-fig.html src="foundations/rope-scaling" cap="<b>三种方法对每一维的压缩倍数。</b>PI 一刀切；NTK 通过调 base 让压缩从高频到低频平滑增加；YaRN 明确分三段。" %}

### NTK-aware scaling 与 Dynamic NTK

NTK-aware 的想法：高频维不用压（它们已经转满很多圈，外推没问题），只压低频维。实现很巧妙，只要**增大 base**：`base' = base · s^{d/(d−2)}`。这样最高频维几乎不变，最低频维正好被压缩 `s` 倍，中间平滑过渡。不微调也有不错的效果。

Dynamic NTK 让缩放因子随当前序列长度变化：长度没超过训练长度时不缩放，超过多少就按比例调 base，短文本质量完全不受影响。

### YaRN

YaRN 把维度按“训练长度内转了多少圈”分成三段：

- 转了很多圈的高频维：**不插值**；
- 一圈都没转完的低频维：**按 PI 插值**；
- 中间的维度：线性过渡。

另外它在注意力 logits 上乘一个温度因子 `√t = 0.1·ln(s) + 1`（实现上乘到 q、k 上），抵消长上下文带来的注意力熵增大。YaRN 用约 0.1% 的预训练数据微调就能扩到 128K，是 Qwen、DeepSeek 等模型的标配。

### LongRoPE

微软的 LongRoPE 不再手工设计每维的缩放规则，而是用进化搜索为每个维度找最优缩放因子，并且对开头若干 token 不做插值。它先扩到 256K 再微调，再搜一次扩到 2M。

### ABF（Adjusted Base Frequency）

最省事的办法是从一开始就用大 base 训练：Llama 3 用 `base = 500000`，Qwen2.5 用 100 万。base 越大，所有维度转得越慢，低频维在长文本里也“没转出圈”，后续扩展更容易。这个方法叫 ABF，常和长文继续训练一起用。

### 训练侧

纯靠修改位置编码（training-free）通常只能扩 2–4 倍。真正的长上下文模型都要在长序列上继续训练：

- **长度课程**：从 4K → 32K → 128K 逐级增加序列长度，每级训练几十亿 token。
- **长文档数据**：书籍、代码仓库、长论文，再加上合成的“长距离依赖”数据；同时保留短数据防止短文本能力下降。
- **Context Parallel**：单卡放不下 128K 序列的激活，要把序列切到多卡上算注意力（见 Infra 篇的 Ring Attention）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
RoPE 用旋转让内积只依赖 m−n；外推失败是低频维见到了没见过的角度。PI 全维压缩，NTK 调 base 只压低频，YaRN 分段并加温度。工程上是“大 base / YaRN + 长文继续训练”。
</div>
