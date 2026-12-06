---
title: 分离式架构
dir: inference
order: 4
node: 分离式架构
topics: [scheduling]
cover: /images/learn/inference/pd-disagg.svg
lead: prefill 和 decode 是两种性质完全不同的负载，放在同一张卡上会互相干扰。分离式架构把它们拆到不同的 GPU 池，再把 KV 从一边传到另一边。这一篇讲 PD 分离的动机、KV 传输、代表系统、MoE 的 Attention-FFN 分离，以及分离之后的调度问题。
goals:
  - 说出 PD 分离的两个动机，以及 KV 传输为什么可以和计算重叠。
  - 对比 DistServe、Splitwise、Mooncake 的侧重点。
  - 解释 AF 分离的思路，以及 PD 比例与路由怎么定。
sections:
  - {t: "PD 分离：动机（干扰、并行度需求不同）、KV 传输（按层流水、RDMA）", id: pd}
  - {t: "代表系统：DistServe、Splitwise、Mooncake（KVCache 为中心）", id: systems}
  - {t: "Attention-FFN 分离（MoE 推理中的 AF 分离）", id: af}
  - {t: "调度：prefill/decode 实例比例、负载感知路由、前缀感知路由", id: schedule}
---

## PD 分离 {#pd}

{% include learn-fig.html src="inference/pd-disagg" cap="<b>PD 分离。</b>prefill 池负责算出 KV 和首 token，把 KV 传给 decode 池继续生成。" %}

### 动机一：干扰

同一个实例里混合 prefill 和 decode：

- 一个长 prefill 插进来，正在 decode 的请求都要等，TPOT 出现尖峰；
- 为了保护 TPOT 而推迟 prefill，TTFT 又会变长；
- chunked prefill 能缓解，但不能消除：每一步里只要有 prefill 块，decode 的时间就会被拉长。

两个 SLO（TTFT 和 TPOT）互相牵制，很难同时满足。

### 动机二：并行度需求不同

- prefill 是计算密集的，适合较小的 TP 甚至单卡，batch 不需要很大就能把算力用满；
- decode 是访存密集的，需要很大的 batch 才能提高利用率，因而需要大量显存存 KV，常用更大的 TP 或 EP；
- 两者对硬件的偏好也不同：prefill 要算力，decode 要带宽和显存容量。分开后甚至可以用不同型号的卡（Splitwise 的思路）。

分离之后，TTFT 只受 prefill 池的负载影响，TPOT 只受 decode 池的负载影响，两个池可以分别按各自的 SLO 扩缩容。

### KV 传输

prefill 算完后，要把这个请求的 KV 从 prefill 实例传到 decode 实例。数据量不小：Llama-3-70B 一个 8K 的请求约 2.6 GB。

- **按层流水**：prefill 每算完一层，就开始传这一层的 KV，同时计算下一层。传输和计算重叠，最后只剩一层的传输时间暴露在 TTFT 里；
- **RDMA**：用 InfiniBand / RoCE 网卡直接在两台机器的 GPU 显存之间搬运（GPUDirect RDMA），不经过 CPU；同机内用 NVLink；
- 传输库：NIXL（NVIDIA Dynamo）、Mooncake Transfer Engine 等；
- 当 prefill 和 decode 实例的 TP 度不同时，还要在传输中做 KV 的重新切分。

## 代表系统 {#systems}

| 系统 | 侧重点 |
|:---|:---|
| **DistServe**（2024） | 以 goodput 为目标：给定 TTFT 和 TPOT 的 SLO，搜索 prefill 和 decode 各自的并行配置和实例数量，最大化每张卡满足 SLO 的请求率；考虑了集群带宽，把 KV 传输尽量放在机内 |
| **Splitwise**（2024） | 从硬件角度出发：prefill 用新一代算力强的 GPU（H100），decode 用便宜、带宽相对充足的上一代 GPU（A100），在成本、功耗上做优化；按层传输 KV |
| **Mooncake**（Kimi，2024） | **以 KVCache 为中心**：集群中所有机器的 CPU 内存和 SSD 组成一个分布式 KV 池；调度器根据前缀缓存命中情况选择 prefill 实例（命中越多需要算的越少），用 KV 池在实例之间共享和传输；在过载时做预测性的早拒绝 |

后来的开源实现：vLLM 和 SGLang 都支持 PD 分离；NVIDIA Dynamo、llm-d 等提供了集群层面的调度。DeepSeek 的线上推理也使用 PD 分离：prefill 和 decode 使用不同的 EP 规模。

**什么时候不该分离**：小模型、短上下文、低并发时，KV 传输和额外的调度复杂度可能得不偿失；单机内 chunked prefill 已经够用。

## Attention-FFN 分离 {#af}

把 PD 分离的思路再往前推一步：在 decode 阶段，把**注意力**和**FFN（MoE 专家）**放到不同的 GPU 上。

- **注意力**：每个请求读自己的 KV，访存密集，需要大量显存存 KV，计算量随上下文长度增长；
- **MoE FFN**：权重巨大但每个 token 只激活少数专家，只要能把足够多的 token 汇聚到每个专家上，就是计算密集的大矩阵乘；
- 分离后，注意力节点可以用大显存、高带宽的配置，按 KV 的需求扩展；专家节点按专家的计算需求扩展；两者通过网络交换激活（每层一次往返）。

MegaScale-Infer（字节）用“乒乓流水”：把 batch 切成多个 micro-batch，在注意力节点和专家节点之间轮流传递，让两边都不空闲，隐藏通信。Step-3 的 AFD（Attention-FFN Disaggregation）也是这个思路。挑战是每层都有一次跨节点通信，对网络延迟非常敏感。

## 调度 {#schedule}

### prefill/decode 实例比例

比例取决于负载特征：

- 输入长、输出短（RAG、文档摘要）：prefill 压力大，需要更多 prefill 实例；
- 输入短、输出长（推理模型、长文生成）：decode 压力大；
- 实际负载在变化，需要根据监控动态调整，或者让部分实例可以在两种角色之间切换。

一种估算方法：分别测出单个 prefill 实例和单个 decode 实例在满足 SLO 时的最大请求率，按目标请求率算出各需要多少个实例。

### 负载感知路由

请求到达时，选择当前负载最低的 prefill 实例（按排队的 token 数而不是请求数）；prefill 完成后，选择 KV 空间足够、batch 未满的 decode 实例。

### 前缀感知路由

把请求发给已经缓存了它的前缀的 prefill 实例，可以省掉大部分 prefill 计算。但这和负载均衡冲突：热门前缀会让某个实例过载。常见做法是综合打分，比如 `得分 = 命中的 token 数 − λ × 排队负载`，或者对热门前缀做多副本。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
PD 分离的动机：prefill 与 decode 互相干扰（TTFT 与 TPOT 牵制），且最优并行度、硬件偏好不同。KV 按层流水通过 RDMA 传输，和计算重叠。DistServe 以 goodput 搜配置；Splitwise 用异构硬件；Mooncake 以分布式 KV 池为中心。AF 分离把 decode 的注意力和 MoE 专家拆到不同节点，用乒乓流水隐藏通信。调度要定 P/D 比例（按输入输出长度），路由在负载均衡和前缀命中之间权衡。
</div>
