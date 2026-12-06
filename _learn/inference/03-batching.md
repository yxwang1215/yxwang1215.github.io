---
title: 批处理与调度
dir: inference
order: 3
node: 批处理与调度
topics: [scheduling]
cover: /images/learn/inference/continuous-batching.svg
lead: 同样的 GPU，调度做得好不好，吞吐能差好几倍。这一篇讲推理服务的调度器每一步在做什么：怎么把请求拼成 batch、长 prompt 怎么不卡住别人、显存不够时先牺牲谁，以及如何在一组卡上同时服务上百个 LoRA。
goals:
  - 说清静态批、动态批和 continuous batching 的区别，以及 continuous batching 为什么吞吐高。
  - 解释 chunked prefill 的动机、做法和代价。
  - 比较抢占时的重算与换出，说明准入控制和多 LoRA 服务的做法。
sections:
  - {t: "静态批处理 → 动态批处理 → continuous batching（iteration-level）", id: cb}
  - {t: "chunked prefill：长 prompt 切块与 decode 混合", id: chunked}
  - {t: "调度策略：FCFS、优先级、最短作业优先、公平性", id: policy}
  - {t: "抢占：重算（recompute）vs 换出（swap）", id: preempt}
  - {t: "准入控制与 KV 预算", id: admission}
  - {t: "多 LoRA 服务（S-LoRA、Punica）", id: multilora}
---

## 从静态批到 continuous batching {#cb}

{% include learn-fig.html src="inference/continuous-batching" cap="<b>静态批处理 vs continuous batching。</b>横轴是 decode 迭代。静态批里短请求结束后槽位空转；continuous batching 每一步都能换入新请求。" %}

- **静态批处理**：攒够 B 个请求一起跑，整批中最长的请求结束后才接下一批。生成长度差异很大（10 个 token 到几千个 token），短请求结束后的槽位一直空着；新请求要等整批结束，排队时间长。
- **动态批处理**：按时间窗口或数量阈值攒批（Triton 等通用推理服务的做法），减少了等待，但仍然是**请求级**调度：一批开始后不能加入新请求。
- **continuous batching**（Orca 提出，也叫 iteration-level scheduling / in-flight batching）：调度粒度是**一次 decode 迭代**。每一步之前，调度器把已结束的请求移出 batch，把等待中的请求加入（先做它的 prefill）。GPU 上的 batch 始终保持满载。

为什么能这样做：decode 时每个请求只贡献 1 个 token，不同请求的序列长度不同也没关系。线性层把所有请求的 token 拼成一个 `[总 token 数, d]` 的矩阵一起算；注意力按请求分别算（PagedAttention 的 kernel 支持每个请求不同的长度）。

效果：吞吐比静态批提升数倍，平均延迟也下降（不用等整批）。这已经是所有主流推理引擎的默认做法。

## chunked prefill {#chunked}

{% include learn-fig.html src="inference/chunked-prefill" cap="<b>chunked prefill。</b>长 prefill 被切成若干块，每一步和正在 decode 的请求拼成一个固定 token 预算的批次。" %}

**问题**：continuous batching 中，一个 32K token 的新请求进来做 prefill，这一步要算几百毫秒，期间所有正在 decode 的请求都停下来等，用户看到的是输出突然卡顿（ITL 尖峰）。反过来，如果 decode 优先，长 prompt 的 TTFT 又会很长。

**做法**（Sarathi-Serve、vLLM 默认开启）：

1. 每一步设定一个 token 预算（比如 512 或 2048）；
2. 先放入所有 decode 请求（每个占 1 个 token）；
3. 剩下的预算分给 prefill：长 prompt 切成块，每一步只处理一块。

**好处**：

- decode 每一步的时间有上界，ITL 平稳；
- prefill 块是计算密集的，decode 是访存密集的，混在一起让每一步的计算和带宽都更饱和（decode 的 token 搭了 prefill 读权重的“便车”）。

**代价**：一个长 prompt 的 prefill 被拆成多步，每步都要重新读一遍权重，并读取之前块已经写入的 KV，TTFT 略微增加。块大小是 TTFT 和 TPOT 之间的权衡：块越大 TTFT 越好、ITL 越差。

## 调度策略 {#policy}

| 策略 | 做法 | 优缺点 |
|:---|:---|:---|
| FCFS | 先到先服务 | 简单、公平；长请求会阻塞后面的短请求（队头阻塞） |
| 优先级 | 按业务等级（付费用户、在线 vs 离线）排序 | 保证重要请求的 SLO；低优先级可能饿死 |
| 最短作业优先（SJF） | 输出短的先做，平均等待时间最小 | 输出长度事先未知，需要预测（用小模型或历史统计预测长度）；长请求可能饿死 |
| 公平调度 | 按用户/租户分配份额（如虚拟 token 计数器，VTC） | 防止某个租户的大量请求挤占所有资源 |

实践中常组合使用：在优先级之内 FCFS，并给等待太久的请求提升优先级（aging）防止饿死。另一个维度是**缓存感知**：SGLang 优先调度前缀缓存命中多的请求，减少重复 prefill，也避免它们的缓存被淘汰。

## 抢占 {#preempt}

continuous batching 下，调度器不知道每个请求最终会生成多长，KV 是按需增长的。运行一段时间后显存可能耗尽，必须暂停一些请求、释放它们的 KV。两种方式：

- **重算（recompute）**：直接丢掉被抢占请求的 KV，之后恢复时把“prompt + 已生成的部分”当作新的 prompt 重新 prefill。没有数据搬运，prefill 又是计算密集、效率高的，通常更快。vLLM 默认用这种方式；
- **换出（swap）**：把 KV 拷到 CPU 内存，恢复时拷回来。受限于 PCIe 带宽，KV 很大时很慢；但在计算资源紧张、KV 不大时可能更划算。

一般优先抢占最晚到达的请求（保证先来的请求能完成），并且整个序列组（并行采样的 n 个序列）一起抢占。抢占率是重要的监控指标：频繁抢占说明 KV 预算不足或者并发设置过高，浪费了大量重算。

## 准入控制与 KV 预算 {#admission}

调度器决定一个新请求是否进入运行队列时，要看 KV 预算：

- **保守**：按 `prompt 长度 + max_tokens` 预留，保证不会被抢占，但大多数请求用不完，显存利用率低；
- **激进**：只按当前长度分配，允许超额订阅，靠抢占兜底，利用率高但有抢占开销；
- 折中：预留一个水位（比如保留 5%–10% 的块作为缓冲），或者根据输出长度的预测来预留。

另外要设置最大并发数和最大 batch token 数，防止单步时间超过 TPOT 的 SLO。超过系统容量时，在网关层排队或直接返回 429，而不是让所有请求一起变慢。

## 多 LoRA 服务 {#multilora}

场景：一个基座模型 + 成百上千个 LoRA 适配器（不同客户、不同任务）。如果每个适配器合并后单独部署，显存和 GPU 会被大量低流量的模型占满。

**S-LoRA**：

- 所有适配器存在 CPU 内存，按需加载到 GPU；
- **统一分页**：适配器权重（不同秩、不同大小）和 KV cache 共用同一个分页显存池，减少碎片；
- 自定义 kernel 在一个 batch 中处理挂着不同适配器的请求；
- 对 LoRA 的计算也做张量并行。

**Punica** 提出 **SGMV**（Segmented Gather Matrix-Vector）kernel：batch 中的请求按适配器分段，基座部分 `xW` 所有请求一起算（一个大 GEMM），LoRA 部分 `xAB` 按段收集各自的 A、B 矩阵批量计算。这样多 LoRA 的 batch 几乎和单模型一样高效。

vLLM 和 SGLang 都已支持多 LoRA（vLLM 用 Punica 风格的 kernel），通过 `max_loras`、`max_lora_rank` 控制同时驻留的适配器数量和最大秩。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
continuous batching 以 decode 迭代为调度单位，结束的请求随时移出、新请求随时加入，batch 始终满载。chunked prefill 把长 prefill 切块和 decode 拼在固定 token 预算里，消除 ITL 尖峰，代价是长 prompt 的 TTFT 略增。调度：FCFS/优先级/SJF/公平 + 缓存感知 + aging。显存不足时抢占：重算（默认，快）或换出（受 PCIe 限制）。准入控制在预留与超额订阅之间折中。多 LoRA：S-LoRA 统一分页 + Punica 的 SGMV kernel。
</div>
