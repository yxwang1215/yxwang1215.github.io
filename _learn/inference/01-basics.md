---
title: 推理基础
dir: inference
order: 1
node: 推理基础
topics: [basics]
cover: /images/learn/inference/roofline.svg
lead: 推理优化的所有手段都建立在一个事实上：decode 阶段的瓶颈是“搬数据”，不是“算”。这一篇讲清生成流程、prefill 与 decode 的区别、各项性能指标，以及怎么用带宽和字节数在纸上估出速度上限。
goals:
  - 画出一次请求从 tokenize 到流式输出的完整流程。
  - 用算术强度和 roofline 解释为什么 prefill 计算密集、decode 访存密集。
  - 准确定义 TTFT、TPOT、吞吐、goodput，并能估算 decode 速度的理论上限。
sections:
  - {t: "自回归生成流程：tokenize → prefill → 逐步 decode → 采样 → detokenize（流式输出）", id: flow}
  - {t: "Prefill vs Decode", id: pd}
  - {t: "性能指标：TTFT、TPOT/ITL、E2E 延迟、吞吐（token/s、req/s）、goodput、P50/P99", id: metrics}
  - {t: "理论上限估算：decode 速度 ≈ 带宽 / 每步读取字节", id: bound}
  - {t: "延迟 vs 吞吐的权衡（batch size、并行度）", id: tradeoff}
---

## 自回归生成流程 {#flow}

{% include learn-fig.html src="inference/gen-loop" cap="<b>一次请求的生命周期。</b>prefill 一次处理整个 prompt；之后每一步 decode 只生成一个 token，把它拼回输入继续。" %}

1. **tokenize**：把文本切成 token id。在 CPU 上做，长文本时也会占几毫秒，服务框架通常把它放在独立的进程里；
2. **prefill**：把整个 prompt 的 n 个 token 一次送进模型，并行计算每一层的 K、V 写入 KV cache，同时得到最后一个位置的 logits，采样出第一个输出 token；
3. **decode**：每一步把上一步生成的 1 个 token 送进模型，读出缓存里的 K、V 做注意力，再把这个 token 的 K、V 追加进缓存。重复直到生成结束符或达到最大长度；
4. **采样**：对 logits 做温度、top-k/top-p、惩罚等处理后采样（见[采样与输出控制]({{ '/interview/learn/inference/09-sampling/' | relative_url }})）；
5. **detokenize 与流式输出**：每生成一个 token 就解码成文本，通过 SSE 推给客户端。注意一个汉字可能跨多个 byte-level token，要等凑成完整的 UTF-8 字符才能输出。

## Prefill vs Decode {#pd}

{% include learn-fig.html src="inference/roofline" cap="<b>Roofline 模型。</b>横轴是每读一个字节做多少次运算。拐点左边受带宽限制，右边受算力限制。" %}

### prefill：GEMM、计算密集、决定 TTFT

prefill 时 n 个 token 同时过每一层，线性层是 `[n, d] × [d, d']` 的矩阵乘（GEMM）。权重读一次，被 n 个 token 复用，计算量与 n 成正比。n 到几百时就已经是计算密集。prefill 的时间决定了**首 token 延迟（TTFT）**。

### decode：GEMV、访存密集、决定 TPOT

decode 时每个请求只有 1 个 token，线性层退化为矩阵乘向量（GEMV）：为了做 `2·d·d'` 次运算，要从显存读入整个 `d×d'` 的权重矩阵。每个参数读进来只用一次。此外注意力还要读出这个请求的全部 KV cache。decode 每一步的时间决定了**每个输出 token 的时间（TPOT）**。

### 算术强度分析与 roofline

**算术强度** = 运算次数 / 访存字节数（FLOP/Byte）。GPU 有两个上限：峰值算力 `P`（FLOP/s）和显存带宽 `B`（Byte/s）。一个 kernel 的可达性能是

$$\text{性能} = \min(P,\ \text{算术强度}\times B)$$

拐点在 `P/B`。H100 SXM 的 BF16 稠密算力 989 TFLOPS、带宽 3.35 TB/s，拐点约 295 FLOP/Byte；A100 是 312 / 2.0 ≈ 156。

**batch 对算术强度的影响**：BF16 权重每个参数 2 字节。batch 为 b 时，读一次权重（`2·d·d'` 字节）做 `2·b·d·d'` 次运算，算术强度约等于 **b**。所以：

- batch = 1 时强度约 1，远在拐点左边，H100 只能用到算力的 0.3%；
- batch 要到两三百才能让线性层变成计算密集；
- 注意力部分不一样：每个请求读自己的 KV，KV 不能在请求之间复用，算术强度不随 batch 增加（约等于 GQA 的组大小），所以长上下文的 decode 注意力始终是访存密集的。

## 性能指标 {#metrics}

{% include learn-fig.html src="inference/metrics-timeline" cap="<b>延迟指标对应时间线上的不同区间。</b>TTFT 包含排队时间。" %}

| 指标 | 定义 | 用户感受 / 用途 |
|:---|:---|:---|
| TTFT（Time To First Token） | 请求到达到第一个 token 返回，包含排队 + prefill | 流式对话中“多久开始出字” |
| TPOT（Time Per Output Token） | 第一个 token 之后，平均每个 token 的时间 | “出字速度”，20 token/s 以上阅读流畅 |
| ITL（Inter-Token Latency） | 相邻两个 token 之间的实际间隔，看分布而不是平均 | 卡顿感；被长 prefill 插队时会出现尖峰 |
| E2E 延迟 | 请求到达到最后一个 token | 非流式 API、Agent 一次工具调用的耗时 |
| 吞吐 | 每秒输出 token 数（或总 token 数）；每秒完成请求数 | 成本：同样的卡每秒产出越多越便宜 |
| goodput | 每秒完成的**满足 SLO** 的请求数 | 真正有用的吞吐：超时的请求不算 |

关系：`E2E ≈ TTFT + (输出长度 − 1) × TPOT`。

**分位数比平均重要**：线上 SLO 一般写成“P99 TTFT < 2 s，P99 TPOT < 50 ms”。平均值好看但 P99 很差，意味着有 1% 的用户体验很糟。压测时要用接近真实的请求长度分布和到达过程（如泊松到达），而不是固定长度。

**goodput** 的意义：一味提高 batch 能提高吞吐，但会让延迟超标。goodput 只统计满足延迟要求的请求，是 DistServe 等论文的优化目标。

## 理论上限估算 {#bound}

decode 每一步至少要把权重和 KV 从显存读一遍，所以

$$\text{单步时间} \gtrsim \frac{\text{权重字节} + \text{batch 内所有 KV 字节}}{\text{显存带宽}}$$

**例 1**：Llama-3-8B，BF16，batch = 1，短上下文，单张 H100。

- 权重 `8×10^9 × 2 = 16 GB`；
- 单步时间 ≥ `16 GB / 3.35 TB/s ≈ 4.8 ms`；
- 上限约 **210 token/s**。实际能达到带宽的 70%–80%，约 150–170 token/s。

**例 2**：同一个模型 INT4 权重量化（约 4.5 GB 含 scale）：单步 ≥ 1.3 ms，上限约 740 token/s。这就是为什么权重量化能直接提升小 batch 的 decode 速度。

**例 3**：Llama-3-70B，BF16，TP = 4 张 H100。权重 140 GB，每张卡读 35 GB，单步 ≥ `35 / 3.35 ≈ 10.4 ms`，再加上每层两次 all-reduce 的通信延迟，实际约 13–15 ms，即 70 token/s 左右。

**MoE 的特殊情况**：每个 token 只激活部分专家。batch = 1 时只需读激活的参数，DeepSeek-V3 每 token 激活 37B；但 batch 大时不同 token 激活不同专家，要读的专家数量迅速上升，接近读全部 671B 参数。

## 延迟 vs 吞吐的权衡 {#tradeoff}

{% include learn-fig.html src="inference/batch-tradeoff" cap="<b>batch 增大时吞吐和延迟的变化。</b>拐点之前加 batch 几乎不影响 TPOT；拐点之后 TPOT 开始线性上升。" %}

**batch size**：在访存受限区，一步 decode 的时间主要由读权重决定，多加几个请求几乎不增加时间，吞吐近乎线性上升。直到：

- 线性层的算术强度到达拐点，变成计算密集；
- 或者 KV cache 读取量变大（请求多、上下文长），每步时间被 KV 读取拉长；
- 或者显存装不下更多请求的 KV。

之后再加 batch，吞吐增长放缓，TPOT 开始上升。服务的工作点由 SLO 决定：在满足 TPOT 要求的前提下取最大的 batch。

**并行度**：

- **TP** 把每层的权重切到多张卡上，每张卡读的字节变少，单步更快，**降低延迟**；代价是每层两次 all-reduce，卡越多通信占比越高，吞吐效率下降；
- **DP**（多副本）不降低单请求延迟，但吞吐线性增加；
- 低延迟场景（实时对话）倾向于较大的 TP；高吞吐场景（离线批处理）倾向于较小的 TP、更多副本、更大的 batch。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
prefill 是 GEMM，计算密集，决定 TTFT；decode 是 GEMV，访存密集，决定 TPOT。batch 为 b 时线性层的算术强度约为 b，H100 拐点约 295。decode 上限 ≈ 带宽 / 每步读取字节：8B BF16 单卡约 200 token/s。加 batch 在访存受限区几乎白送吞吐，过拐点后延迟上升；TP 降延迟、DP 加吞吐。线上看 P99 的 TTFT/TPOT 和 goodput。
</div>
