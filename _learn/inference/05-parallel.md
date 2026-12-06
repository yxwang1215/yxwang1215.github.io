---
title: 并行推理
dir: inference
order: 5
node: 并行推理
topics: [scheduling, engine]
cover: /images/learn/inference/dp-ep.svg
lead: 模型一张卡放不下、或者一张卡跑得不够快时，就要把它切到多张卡上。推理和训练的并行目标不一样：训练只看吞吐，推理还要看单请求延迟。这一篇讲 TP、PP、EP 在推理中的取舍，DeepSeek 式的大 EP 部署，以及超长 prefill 的序列并行。
goals:
  - 说明 TP 为什么能降低单请求延迟、PP 为什么不能，以及各自的通信。
  - 解释大 EP + 大 batch 的 MoE 部署方式和 DP attention 的作用。
  - 说出超长 prefill 用序列/上下文并行的做法。
sections:
  - {t: "TP：降低单请求延迟，通信 all-reduce", id: tp}
  - {t: "PP：扩展显存、吞吐，延迟不降", id: pp}
  - {t: "EP：MoE 推理（大 EP + 大 batch，DeepSeek 推理部署方式）", id: ep}
  - {t: "DP attention + EP MoE 的组合", id: dpattn}
  - {t: "序列并行处理超长 prefill", id: sp}
---

{% include learn-fig.html src="inference/tp-pp" cap="<b>TP 与 PP 在 decode 一步中的时间线。</b>TP 让每张卡只读 1/4 的权重并同时计算；PP 让请求依次经过每一段。" %}

## TP {#tp}

张量并行把每一层的权重矩阵切到多张卡上（Megatron 的切法：注意力按头切、FFN 第一个矩阵按列切、第二个按行切），每层结束时做一次 all-reduce 汇总（注意力和 FFN 各一次，每层两次）。切分细节见[训练 Infra · 模型并行]({{ '/interview/learn/infra/04-model-parallel/' | relative_url }}#tp)。

**为什么能降低延迟**：decode 是访存密集的，一步的时间主要是读权重。TP = 4 时每张卡只读 1/4 的权重，读取时间变成 1/4。KV cache 也按头切分，每张卡只读自己负责的头。

**代价**：每层两次 all-reduce。decode 时每次 all-reduce 的数据量很小（`batch × d` 个元素），主要是**延迟**而不是带宽：一个 70B 模型 80 层就是 160 次 all-reduce，每次 10–20 微秒，加起来 2–3 毫秒，在 10 毫秒级的单步里占比可观。所以：

- TP 一般限制在一台机器内（NVLink），跨机做 TP 延迟太大；
- TP 越大，通信占比越高，效率越低；8 卡 TP 很常见，再大就很少了；
- 优化：用 NVLS 等低延迟 all-reduce 算法、把 all-reduce 和下一层的计算融合（如 AllReduce + RMSNorm 融合 kernel）、用 CUDA Graph 减少 launch 开销。

另一个限制：TP 度不能超过 KV 头数（GQA 有 8 个 KV 头时，TP = 16 就要复制 KV 头，浪费显存）。

## PP {#pp}

流水线并行按层切分：GPU 0 放第 1–20 层，GPU 1 放第 21–40 层……一个请求依次经过每一段。

- **延迟不降**：每张卡读 1/4 的权重，但请求要串行经过 4 段，总时间和单卡差不多（再加上段间传输）；
- **作用**：扩展显存（模型一台机器装不下时，跨机用 PP，因为段间只需传一次激活，通信量小、对网络延迟不敏感）；提高吞吐（多个 micro-batch 同时在不同段上执行，流水线填满后每张卡都在工作）；
- 推理中常见的组合是机内 TP + 机间 PP，例如 405B 模型在两台 8 卡机上部署为 TP = 8、PP = 2。

## EP {#ep}

MoE 模型的参数绝大部分在专家里（DeepSeek-V3 共 671B，激活 37B）。专家并行把不同专家放到不同的卡上，token 通过 all-to-all 被发送到它路由到的专家所在的卡（dispatch），算完再发回来（combine）。

**为什么 MoE 推理要大 EP + 大 batch**：

- 每个专家只处理路由到它的 token。batch 小的时候，每个专家只分到几个 token，又回到了“读一大块权重只算几个 token”的访存瓶颈；
- 要让每个专家的矩阵乘变成计算密集，需要每个专家分到足够多的 token，即全局 batch 要非常大；
- 大 EP 把专家分散到很多卡上（每张卡只放几个专家），每张卡读的权重少，汇聚到每个专家的 token 多。

**DeepSeek 的部署方式**（官方公布的 V3/R1 推理系统）：

- prefill 阶段：EP = 32（4 台机），每卡 9 个路由专家 + 1 个共享专家；
- decode 阶段：EP = 144（18 台机），每卡 2 个路由专家 + 1 个共享专家，外加冗余专家用于负载均衡；
- 用双 micro-batch 重叠：一个 micro-batch 在算注意力时，另一个在做 all-to-all 通信；
- 用 DeepEP 库做高效的 all-to-all（机内 NVLink、机间 RDMA）。

### 2026：大 EP + PD 分离成为大 MoE 的标准部署

- **为什么**：MoE 总参数大，但每个 token 只激活少数专家。EP 小时每张卡要放很多专家，显存被权重占满，KV 空间和 batch 都上不去，每个专家分到的 token 也少、GEMM 效率低。把专家分散到几十上百张卡后，每卡只放少数专家，省出显存给 KV cache，batch 变大，算术强度上升。
- **怎么配**：prefill 和 decode 分到不同实例（PD 分离），各自选择并行度和 batch；decode 侧用大 EP，注意力部分用 DP（避免 MLA 在 TP 下重复存 KV），配合 DeepEP 的低延迟 all-to-all、专家负载均衡（冗余专家 + 动态放置，EPLB），以及两个 micro-batch 交替执行来重叠通信与计算。
- **实践**：SGLang 在 96 张 H100 上复现了 DeepSeek 官方的吞吐，之后推广到 Kimi K2（128 张 H200）和 Blackwell。更进一步的 Attention-FFN 分离（AFD）把注意力和专家放到不同 GPU 组，两组之间流水，可以独立扩缩。

## DP attention + EP MoE {#dpattn}

{% include learn-fig.html src="inference/dp-ep" cap="<b>DP attention + EP MoE。</b>注意力按数据并行，每张卡处理自己那部分请求；专家按专家并行分布在所有卡上。" %}

如果注意力部分用 TP，问题出在 MLA 或者 KV 头很少的模型上：DeepSeek-V3 的 MLA 只缓存一个 512 维的潜向量，**无法按头切分**，TP 时每张卡都要存完整的 KV，等于复制了 TP 份，浪费大量显存。

**DP attention**：注意力部分不切分，每张卡持有一份完整的注意力权重（注意力的参数量相对较小），各自处理不同的请求，只存自己请求的 KV。KV 不重复，能容纳的并发请求数翻 TP 倍。

到了 MoE 层，所有卡上的 token 一起通过 all-to-all 分发到专家；MoE 算完再收回各自的卡继续下一层的注意力。

这是 SGLang 等引擎部署 DeepSeek 时的标准配置。难点：

- 不同卡上的请求长度不同，注意力的耗时不均，所有卡要在 MoE 层同步，快的卡等慢的卡；
- 专家负载不均衡（热门专家），需要冗余专家和动态的专家放置（EPLB）。

## 序列并行处理超长 prefill {#sp}

一个 1M token 的 prompt，单卡 prefill 要几分钟，TTFT 不可接受；注意力的中间状态也可能放不下。可以把序列切到多张卡上并行 prefill：

- **上下文并行（ring attention 风格）**：每张卡负责序列的一段，计算自己那段的 Q 和所有段 K、V 的注意力。K、V 块在卡之间环形传递，传输和计算重叠。因果 mask 下要做负载均衡（比如把序列切成 2N 块，每张卡拿首尾各一块）；
- **Ulysses 风格**：在注意力前用 all-to-all 把“按序列切分”转换成“按头切分”，每张卡计算部分头的完整序列注意力，算完再转回来；
- prefill 完成后，KV 分布在多张卡上，decode 时要么保持分布式（每步各卡算部分注意力再合并），要么汇集到 decode 实例。

Mooncake、Kimi 等支持百万上下文的服务都使用了类似的并行 prefill。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
TP 按头/列/行切每层，每卡读 1/TP 权重，降低 decode 延迟；每层两次 all-reduce，延迟敏感，限机内。PP 按层切，单请求延迟不降，用于跨机扩显存、提吞吐。MoE 要大 EP + 大 batch 才能让每个专家分到足够多 token（DeepSeek decode EP=144，双 micro-batch 重叠通信）。MLA 无法按头切，用 DP attention 避免 KV 复制，再接 EP MoE。超长 prefill 用 ring attention 或 Ulysses 切序列。
</div>
