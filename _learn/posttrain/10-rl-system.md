---
title: RL 系统与工程
dir: posttrain
order: 10
node: RL 系统与工程
topics: [agentic]
cover: /images/learn/posttrain/async-rollout.svg
lead: 大模型 RL 的一次迭代里，80% 以上的时间可能都花在生成上。RL 系统要解决的是：生成和训练两种负载怎么共享 GPU、权重怎么同步、长尾样本怎么不拖慢整体、异步之后的 off-policy 偏差怎么修正。
goals:
  - 说出 verl、OpenRLHF、TRL、NeMo-RL 的定位和架构特点。
  - 比较共置与分离部署、同步与异步 rollout 的优缺点。
  - 解释训推不一致的来源，以及截断重要性采样怎么修正。
sections:
  - {t: "框架：verl（HybridFlow）、OpenRLHF（Ray）、TRL、NeMo-RL", id: frameworks}
  - {t: "生成引擎：vLLM/SGLang；训练引擎：FSDP/Megatron；权重同步", id: engines}
  - {t: "共置（colocate）vs 分离部署", id: colocate}
  - {t: "同步 vs 异步 rollout；样本陈旧度控制；部分 rollout", id: async}
  - {t: "训推不一致：logprob 差异、截断重要性采样修正", id: mismatch}
  - {t: "长尾生成：动态 batch、超长样本截断、流式训练", id: longtail}
---

一次 RL 迭代的步骤：rollout（策略生成回答）→ 打分（RM 前向或规则判分）→ 计算 logprob（actor、reference，以及 PPO 的 critic）→ 计算优势 → 训练（多个 mini-batch 的前向反向）→ 把新权重同步给生成引擎。生成是自回归的、访存密集；训练是大矩阵乘、计算密集。两种负载的最优并行方式和显存布局完全不同。

## 框架 {#frameworks}

| 框架 | 来源 | 架构 | 特点 |
|:---|:---|:---|:---|
| verl（HybridFlow） | 字节 | 单控制器 + 多 worker；Ray 调度 | 用单个控制器写算法流程，worker 内部 SPMD；默认 actor 训练和生成共置；后端支持 FSDP、Megatron，生成支持 vLLM、SGLang；社区最活跃 |
| OpenRLHF | 开源社区 | Ray 把 actor、critic、reference、reward 放到不同的 GPU 组 | 分离部署，生成用 vLLM；代码清晰，上手容易 |
| TRL | Hugging Face | 基于 Transformers 和 Accelerate | 覆盖 SFT、DPO、GRPO 等几乎所有算法；适合中小规模实验，大规模性能一般 |
| NeMo-RL | NVIDIA | Ray + Megatron-Core | 面向超大规模；和 NeMo 生态集成 |

**HybridFlow** 的核心思想：RL 的数据流（谁调用谁、数据怎么流动）适合用单控制器表达，写起来像单机程序；而每个模型内部的计算适合用多控制器（SPMD）执行，跑得快。两者结合，既灵活又高效。

此外还有面向异步训练的 AReaL、slime、ROLL 等框架。

## 生成引擎与训练引擎 {#engines}

### 两套引擎

- **生成**：vLLM 或 SGLang。PagedAttention、continuous batching、CUDA Graph 使生成比 HF `generate` 快一个数量级。推理时常用较小的 TP（比如 TP=2 或 4）、多个 DP 副本。
- **训练**：FSDP（简单、灵活，中等规模首选）或 Megatron（TP/PP/EP 完整，超大模型和 MoE 首选）。

### 权重同步

每次训练更新后，生成引擎必须拿到最新的权重。

- **共置时**：同一组 GPU 上，训练引擎的参数分片（FSDP 分片或 Megatron 的 TP/PP 切分）要转换成推理引擎的切分方式（通常是不同的 TP 度），在 GPU 之间 all-gather 再重新切分，直接写入推理引擎的显存，不经过磁盘；
- **分离时**：训练集群通过 NCCL broadcast 或 RDMA 把权重发给推理集群。几百 GB 的权重，同步时间可能达到数十秒，需要和训练重叠（比如分桶流水线式传输）。

## 共置 vs 分离部署 {#colocate}

{% include learn-fig.html src="posttrain/colocate" cap="<b>共置与分离。</b>共置：同一组 GPU 在生成和训练之间分时切换；分离：两组 GPU 各自专门做一件事。" %}

**共置（colocate）**：所有模型和两种引擎放在同一组 GPU 上，分时切换。生成阶段把训练的优化器状态和梯度卸载（或释放），给 KV cache 腾显存；训练阶段释放推理引擎的 KV cache。

- 优点：所有 GPU 在每个阶段都在工作，没有某一组空闲的问题；资源配置简单；
- 缺点：阶段切换有开销（卸载/加载、显存重整）；天然是同步的，生成长尾时训练只能等。

**分离（disaggregated）**：一组 GPU 专门生成，另一组专门训练。

- 优点：两边可以用各自最优的并行配置；可以做异步，生成和训练流水线重叠；
- 缺点：需要权重同步；两组的资源比例需要调，比例不对时一边会空闲。

小规模和同步训练用共置；大规模、长生成、Agentic RL 用分离 + 异步。

## 同步 vs 异步 rollout {#async}

{% include learn-fig.html src="posttrain/async-rollout" cap="<b>同步 vs 异步 rollout。</b>同步模式下最长的那条生成决定了每一步的时间；异步模式下生成和训练重叠。" %}

**同步**：一个 batch 的所有样本生成完才开始训练，训练完才开始下一批生成。严格 on-policy。推理模型的回答长度从几百到几万 token 不等，一个 batch 里最长的那条决定了整批的时间，大部分 GPU 在等。

**异步**：生成持续进行，生成好的样本放进缓冲区，训练从缓冲区取数据。生成和训练流水线重叠，GPU 利用率高。代价是训练用的样本可能是几个版本之前的策略生成的，变成了 off-policy。

### 样本陈旧度控制

定义陈旧度（staleness）= 当前策略版本 − 生成该样本的策略版本。

- 设置上限，比如最多落后 1–4 个版本，超出的样本丢弃；
- 在损失中用重要性比率 `π_θ/π_behavior` 修正（PPO 本身就有这个比率，只是 `π_old` 要换成实际生成样本的策略）；
- AReaL 提出“解耦 PPO”：把行为策略（生成数据的策略）和近端策略（clip 的中心）分开，允许更大的陈旧度。

### 部分 rollout

超长样本在一次迭代内生成不完。可以先暂停，把已生成的部分保存下来，下一次迭代**用新的权重**继续生成。这样一条样本的不同部分来自不同版本的策略，需要记录每个 token 对应的策略版本或 logprob，以便正确计算重要性比率。Kimi k1.5 使用了这种方法。

## 训推不一致 {#mismatch}

### logprob 差异

计算 PPO 比率时需要 `π_old(a_t)`。理论上它应该等于生成时的概率，但实践中：

- 生成引擎（vLLM）和训练引擎（FSDP）用不同的 kernel、不同的并行切分、不同的累加顺序；
- 推理引擎可能用了 FP8 KV cache、不同的 attention 后端；
- MoE 模型上，微小的数值差异可能导致路由选到不同的专家。

结果是同一个 token 在两个引擎下的 logprob 可能差很多，即使权重完全相同。这相当于数据是由另一个策略（推理引擎的策略）生成的，训练变成隐式的 off-policy，严重时会导致训练崩溃。

### 截断重要性采样修正

既然数据来自推理引擎的策略 `π_vllm`，就用重要性比率修正：

$$\nabla J \approx \mathbb E_{a\sim\pi_{vllm}}\Big[\min\Big(\frac{\pi_{fsdp}(a)}{\pi_{vllm}(a)},\ C\Big)\cdot\nabla\log\pi_\theta(a)\cdot\hat A\Big]$$

比率被截断在常数 `C` 以下（TIS，truncated importance sampling），防止个别 token 的比率过大导致方差爆炸。也有做法是直接屏蔽比率偏离过大的 token 或序列。

另一种思路是从根上减少差异：推理和训练使用相同的数值精度和 kernel，确定性推理（batch 不变的 kernel）等。日常应该监控两个引擎 logprob 差的分布。

## 长尾生成 {#longtail}

- **动态 batch**：按 token 数而不是样本数组织 batch，长样本少放几个、短样本多放几个，让每个 micro-batch 的计算量均衡；
- **超长样本截断**：设最大生成长度，被截断的样本可以屏蔽掉损失（DAPO 的 overlong filtering）或给软惩罚；
- **过量采样**：发出比需要更多的请求，收集到足够的样本就开始训练，取消剩下还没完成的长尾请求（注意这会引入偏差：偏向于短回答）；
- **流式训练**：样本一生成完就送进训练流水线，不等整个 batch。和异步 rollout 配合使用。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
RL 系统 = 推理引擎（vLLM/SGLang）做 rollout + 训练引擎（FSDP/Megatron）做更新 + 权重同步。verl 用单控制器描述数据流、多控制器执行计算，默认共置。共置资源利用率高但只能同步；分离可做异步，需同步权重、调资源比例。异步 rollout 解决长尾空等，代价是 off-policy，要控制陈旧度并用重要性比率修正。训推引擎 logprob 不一致会导致隐式 off-policy，用截断重要性采样修正并监控差值。
</div>
