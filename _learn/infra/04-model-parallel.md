---
title: 模型并行
dir: infra
order: 4
node: 模型并行
topics: [tp-pp, ep-precision]
cover: /images/learn/infra/pp-schedule.svg
lead: 当一张卡放不下一层、一个序列或一个 MoE 的全部专家时，就要切模型本身。TP 切矩阵、SP/CP 切序列、PP 切层、EP 切专家，每种切法都有自己的通信模式和适用的网络位置。这一篇逐个讲清，最后讲它们怎么组合成 4D/5D 并行。
goals:
  - 画出 Megatron TP 的 MLP 和注意力切法，说出前向反向各几次 all-reduce。
  - 解释 SP、Ring Attention、Ulysses 的做法，以及因果 mask 下的 zigzag 负载均衡。
  - 写出 PP 的气泡率，比较 GPipe、1F1B、交错 1F1B、Zero Bubble、DualPipe。
  - 估算 EP 的 all-to-all 通信量，并按“TP 机内、PP 跨机、DP 最外层”设计并行配置。
sections:
  - {t: "张量并行（TP）", id: tp}
  - {t: "序列并行（Megatron SP）：切分 Norm/Dropout 区域，all-reduce → reduce-scatter + all-gather", id: sp}
  - {t: "上下文并行（CP）", id: cp}
  - {t: "流水线并行（PP）", id: pp}
  - {t: "专家并行（EP）", id: ep}
  - {t: "3D/4D/5D 并行组合", id: combo}
---

## 张量并行（TP） {#tp}

### MLP 列切 + 行切；Attention 按头切

{% include learn-fig.html src="infra/tp-mlp" cap="<b>Megatron TP 的 MLP 切分。</b>第一个线性层按列切、第二个按行切，中间的激活函数各卡独立计算，末尾一次 all-reduce。" %}

MLP 是 `Y = GeLU(XA)·B`。设 TP 度为 t：

- **A 按列切**成 `[A_1, …, A_t]`，每张卡算 `XA_i`，得到中间激活的一部分（`d_ff/t` 维）。GeLU 是逐元素的，可以在每张卡上独立计算，不需要通信；
- **B 按行切**成 `[B_1; …; B_t]`，每张卡算 `GeLU(XA_i)·B_i`，得到的是最终输出的一个**部分和**；
- 一次 **all-reduce** 求和得到完整的 Y。

如果反过来（A 按行切），GeLU 之前就要先 all-reduce 求和，多一次通信。

**注意力**：Q、K、V 的投影矩阵按**头**列切，每张卡负责 `a/t` 个头，各自独立计算注意力（头与头之间本来就没有交互）；输出投影按行切，末尾一次 all-reduce。

### 通信：每层前向 2 次 all-reduce、反向 2 次

用 Megatron 的记号，每个 TP 区域的入口是 `f` 算子（前向恒等、反向 all-reduce），出口是 `g` 算子（前向 all-reduce、反向恒等）。注意力和 MLP 各有一对，所以每层**前向 2 次、反向 2 次** all-reduce，每次的数据量是 `b × s × h` 个元素。这些通信处在计算的关键路径上，很难和计算重叠（后来有一些工作把 GEMM 切块与通信流水化）。

### Embedding 与输出层的词表并行、并行交叉熵

- **词表并行的 embedding**：embedding 表按词表维切分，每张卡存 `V/t` 个词的向量。每张卡只查自己范围内的 token，范围外的输出 0，然后 all-reduce 求和；
- **输出层**：lm_head 也按词表维切分，每张卡算出 `V/t` 个词的 logits。如果直接 all-gather 成完整的 logits 再算交叉熵，`b × s × V` 的张量非常大；
- **并行交叉熵**：每张卡在自己的 logits 分片上算局部的最大值和指数和，只 all-reduce 这两个标量（每个 token 两个数），以及目标 token 所在分片的 logit。通信量从 `b·s·V` 降到 `O(b·s)`。

### TP 规模上限与 NVLink 依赖

- 每层 4 次 all-reduce 在关键路径上，通信必须非常快，所以 **TP 限制在机内的 NVLink 域**（一般 ≤ 8）。跨机做 TP 性能会急剧下降；
- TP 越大，每张卡上的矩阵越小，GEMM 效率越低（小矩阵用不满 Tensor Core），通信占比越高；
- TP 度不能超过注意力头数，GQA 下超过 KV 头数时要复制 KV 头。

## 序列并行（Megatron SP） {#sp}

{% include learn-fig.html src="infra/megatron-sp" cap="<b>Megatron 序列并行。</b>TP 区域之外的 LayerNorm 和 Dropout 按序列维切分。" %}

TP 只切分了注意力和 MLP 内部的激活；TP 区域之外的 LayerNorm、Dropout、残差连接的激活在每张卡上都是**完整的一份**（`b × s × h`），占了 TP 下激活显存的很大一部分。

Megatron SP：在这些区域**按序列维切分**，每张卡只处理 `s/t` 个 token（LayerNorm 和 Dropout 对每个 token 独立计算，可以直接切）。

通信的变化：原来 TP 区域出口的 all-reduce 被拆成：

- TP 区域出口：**reduce-scatter**（求和并按序列切分，进入 SP 区域）；
- TP 区域入口：**all-gather**（把序列拼回完整的，进入 TP 区域）。

因为 `all-reduce = reduce-scatter + all-gather`，**通信量不变**，但 SP 区域的激活降到了 `1/t`。和选择性重算一起，激活显存可以降低约 5 倍。

## 上下文并行（CP） {#cp}

当序列长到单卡放不下一个样本的激活（几十万、上百万 token），就要把**整个序列**切到多张卡上，所有层都按序列切。难点在注意力：每个 query 需要看到它之前**所有**位置的 K、V。

{% include learn-fig.html src="infra/ring-attention" cap="<b>Ring Attention 与 zigzag 切分。</b>Q 留在本卡，K/V 块沿环传递；因果 mask 下用 zigzag 切分让每张卡的计算量相同。" %}

### Ring Attention（K/V 环形传递、与计算重叠）

- 序列切成 N 段，每张卡持有自己段的 Q、K、V；
- 进行 N 步：每一步，每张卡用自己的 Q 和当前持有的 K/V 块计算注意力，用 online softmax 累加结果；同时把 K/V 块发给环上的下一张卡，从上一张卡接收新的块；
- 只要一个块的注意力计算时间大于传输时间，通信就能完全被隐藏。每张卡的显存只需要存自己的 Q 和两个 K/V 块。

### 因果负载均衡（zigzag 切分）

因果 mask 下，后面的 token 要和更多的 K/V 计算，前面的 token 几乎不用算。如果按顺序切分，最后一张卡的计算量是第一张卡的好几倍，大家要等最慢的那张。

**zigzag 切分**：把序列切成 2N 块，第 i 张卡拿第 i 块和第 `2N−1−i` 块（一头一尾）。这样每张卡的计算量相同。Megatron-CP、Llama 3 的长上下文训练都使用这种切分。

### DeepSpeed Ulysses（all-to-all 切换序列/头维度）

另一种思路：

- 注意力之外，按序列切（每张卡 `s/N` 个 token，所有头）；
- 注意力之前，一次 **all-to-all** 把切分方式转换成按头切（每张卡完整序列，`a/N` 个头）；
- 各卡独立计算自己那些头的完整注意力（可以直接用 FlashAttention）；
- 注意力之后，再一次 all-to-all 转回按序列切。

对比：

| | Ring Attention | Ulysses |
|:---|:---|:---|
| 通信 | 点对点传 K/V，可以和计算重叠 | 两次 all-to-all，较难重叠 |
| 并行度上限 | 不受头数限制 | 不能超过头数（GQA 下受 KV 头数限制） |
| 注意力 kernel | 需要分块累加的实现 | 直接用现成的 FlashAttention |

实践中也常把两者组合（USP / 2D 上下文并行）：机内用 Ulysses，机间用 Ring。

## 流水线并行（PP） {#pp}

{% include learn-fig.html src="infra/pp-schedule" cap="<b>GPipe 与 1F1B 调度。</b>两者的气泡（灰色）相同，但 1F1B 同时在途的 micro-batch 更少，激活显存更小。" %}

把模型按层切成 p 个 stage 放到 p 张卡上，stage 之间点对点传递激活（前向）和激活的梯度（反向）。通信量小（每个 micro-batch 只传一次 `b × s × h`），适合跨机。

### GPipe、1F1B、交错 1F1B

- **GPipe**：把 batch 切成 m 个 micro-batch，先依次做完所有 micro-batch 的前向，再依次做所有反向。每个 stage 需要同时保存 **m** 个 micro-batch 的激活；
- **1F1B**（PipeDream-Flush）：每个 stage 先做 `p − 1 − stage` 个前向预热，然后进入稳态：一个前向、一个反向交替，最后把剩下的反向做完。一个 micro-batch 的反向做完就可以释放它的激活，所以每个 stage 最多同时保存 **p** 个 micro-batch 的激活（与 m 无关）。气泡和 GPipe 相同；
- **交错 1F1B（virtual stage）**：每张卡不是负责连续的一段层，而是负责 v 段不连续的层（比如 4 卡、v = 2 时，卡 0 负责第 1、5 段）。每段更小，流水线“填充”和“排空”更快，气泡降为原来的 1/v；代价是 stage 间的通信次数变为 v 倍。

### 气泡率

设每个 micro-batch 在一个 stage 上的前向加反向时间为 t。流水线启动时，后面的 stage 要等前面的 stage 把第一个 micro-batch 传过来；结束时，前面的 stage 要等后面的反向传回来。总的空闲时间为 `(p − 1)·t`，有效计算时间为 `m·t`：

$$\text{气泡率} = \frac{p-1}{m + p - 1}$$

所以 **m 要远大于 p**（通常 m ≥ 4p）。但 m 越大，同一全局 batch 下每个 micro-batch 越小，GEMM 效率可能下降；或者全局 batch 被迫变大。

### Zero Bubble（拆分 B/W）、DualPipe（双向 + 通信重叠）

- **Zero Bubble**（Sea AI Lab）：把反向拆成两部分：**B**（计算对输入的梯度，下一个 stage 等着要）和 **W**（计算对权重的梯度，没人等着要）。B 必须及时做，W 可以推迟，用来填补气泡。精心调度后气泡可以接近 0（代价是需要暂存一些中间结果，以及优化器 step 前的同步需要特殊处理）；
- **DualPipe**（DeepSeek-V3）：从流水线的两端**同时**送入 micro-batch（两个方向的流水线），并且把每个前向块和反向块再细分为注意力、all-to-all dispatch、MLP、all-to-all combine 等部分，使一个 micro-batch 的计算与另一个 micro-batch 的通信重叠。在 H800 受限的 NVLink 带宽下，几乎完全隐藏了 EP 的 all-to-all 通信，同时气泡也比 1F1B 小。代价是每张卡要存两份参数（两个方向）。

### stage 划分与负载均衡、激活显存与 micro-batch 数

- **负载均衡**：各 stage 的计算时间要尽量相同，最慢的 stage 决定流水线速度。第一个 stage 有 embedding，最后一个 stage 有 lm_head 和损失计算（大词表时很重），通常要给它们少分几层；
- **激活显存不均衡**：1F1B 中第 0 个 stage 同时在途的 micro-batch 最多（p 个），最后一个 stage 只有 1 个。所以第一个 stage 的激活显存最大，常常是整个系统的显存瓶颈；
- **micro-batch 数**：m 增大能降低气泡，但会增加激活显存（GPipe）或不影响（1F1B），同时受全局 batch 的限制。

## 专家并行（EP） {#ep}

### all-to-all dispatch/combine；通信量估算

MoE 层把不同的专家放到不同的卡上（EP 度为 e，每张卡放 `E/e` 个专家）。每个 MoE 层：

1. 路由：每个 token 选出 top-k 个专家；
2. **dispatch**（all-to-all）：每个 token 的隐藏向量被发送到它所选专家所在的卡；
3. 专家计算；
4. **combine**（all-to-all）：结果发回 token 原来所在的卡，按门控权重加权求和。

**通信量估算**：每张卡有 T 个 token，每个 token 发到 k 个专家，隐藏维 h，BF16 2 字节。假设路由均匀，发往其他卡的比例为 `(e−1)/e`：

$$\text{每层每卡发送} \approx 2 \times T \times k \times h \times 2\ \text{字节} \times \frac{e-1}{e}$$

（前面的 2 是 dispatch + combine）。例：T = 8192，k = 8，h = 7168：`2 × 8192 × 8 × 7168 × 2 ≈ 1.9 GB` 每层，DeepSeek-V3 有 58 个 MoE 层，前向就要传约 100 GB，反向再来一遍。这就是 MoE 训练最大的通信负担，必须精心优化。

### EP 与 TP/DP 的组合；专家放置与冗余专家

- **EP 与 DP**：专家参数按 EP 切分，而注意力等非专家参数在 EP 组内是复制的（相当于数据并行）。常见做法是 EP 组复用 DP 组的一部分：注意力部分做 DP，MoE 部分做 EP；
- **EP 与 TP**：专家本身很小时（细粒度专家）通常不再对专家做 TP；大专家可以在专家内部再做 TP；
- **专家放置**：把经常被一起选中的专家放在同一台机器上，减少跨机通信；
- **冗余专家**：热门专家的负载远高于平均，负载最重的卡拖慢所有人。可以把热门专家复制多份放在不同卡上，分摊负载（DeepSeek 的 EPLB，根据统计的负载周期性地调整）。

### 通信优化

- **node-limited routing**（DeepSeek-V3）：限制每个 token 最多只能被路由到 M 个节点（V3 中 M = 4）上的专家。先按节点选出得分最高的 M 个节点，再在这些节点内选 top-k 专家。这样跨机（IB）的流量有上界，到达目标节点后再通过 NVLink 转发到具体的卡；
- **DeepEP**：DeepSeek 开源的 all-to-all 通信库。训练和 prefill 用高吞吐的 kernel（IB 跨机 + NVLink 机内转发）；推理 decode 用低延迟的纯 RDMA kernel；支持 FP8 的 dispatch；用很少的 SM 完成通信，留更多的 SM 给计算；
- **计算通信重叠**：把 batch 切成两个 micro-batch，一个在做专家计算时另一个在做 all-to-all（DualPipe 的思路，也用在推理中）。

## 3D/4D/5D 并行组合 {#combo}

{% include learn-fig.html src="infra/parallel-groups" cap="<b>64 张卡的 4D 并行划分。</b>TP 组是一台机器内的 8 张卡；PP 组跨两台机器；DP 组是不同副本中位置相同的卡。" %}

### 进程组划分

总卡数 = TP × PP × DP（× CP，× EP 复用 DP）。每张卡属于多个进程组：

- **TP 组**：同一层、同一 stage、同一副本中切分矩阵的那几张卡；
- **PP 组**：同一副本中负责不同 stage 的卡；
- **DP 组**：不同副本中位置相同的卡（梯度 all-reduce 发生在这里）；
- **CP 组**：负责同一个序列的不同片段的卡；
- **EP 组**：MoE 层中分担不同专家的卡。

Megatron 中 rank 的排布顺序决定了哪些卡在同一个组里，一般让变化最快的维度是 TP，这样 TP 组由连续的 rank 组成，正好是一台机器内的 8 张卡。

### 配置原则

1. **TP 放机内**：通信最频繁，必须走 NVLink，TP ≤ 8；
2. **CP 次之**：长序列时需要，环形通信可以和计算重叠，可以跨机但最好在机内或相邻机器；
3. **PP 跨机**：点对点通信量小，对带宽要求低；用于模型太大、TP 8 也放不下的情况；
4. **DP 最外层**：每步只有一次梯度同步，而且可以和反向重叠；用 ZeRO-1 或 FSDP 切分优化器状态；
5. **EP** 根据专家数和通信能力决定，常和 DP 共享维度。

### 示例计算

**70B 稠密模型，512 张 H800，序列 8K**：

- 模型状态 `70B × 16 = 1120 GB`，激活也很大；
- TP = 8（机内）：每张卡的层参数降到 1/8；
- PP = 4：80 层分成 4 个 stage，每个 stage 20 层；TP × PP = 32 张卡构成一个完整的模型副本；
- DP = 512 / 32 = 16，加 ZeRO-1 切优化器状态；
- 每卡模型状态：参数和梯度 `70B × 4 字节 / 32 ≈ 8.8 GB`，优化器 `70B × 12 / (32 × 16) ≈ 1.6 GB`；激活在 SP + 选择性重算下约 20–30 GB；合计远低于 80 GB。

详细的完整算例见[系统设计题]({{ '/interview/learn/infra/11-system-design/' | relative_url }})。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
TP：MLP 列切 + 行切、注意力按头切，每层前向 2 次 + 反向 2 次 all-reduce，必须在机内。SP：TP 区域外按序列切，all-reduce 拆成 reduce-scatter + all-gather，通信不变、激活降到 1/t。CP：Ring Attention 环形传 K/V 并与计算重叠，zigzag 平衡因果负载；Ulysses 用 all-to-all 在序列和头维度间切换。PP：气泡率 `(p−1)/(m+p−1)`，1F1B 把激活降到 p 份，交错降气泡到 1/v，Zero Bubble 拆 B/W，DualPipe 双向 + 通信重叠。EP：两次 all-to-all，node-limited routing、DeepEP、冗余专家。排布原则：TP 机内、PP 跨机、DP 最外层。
</div>
