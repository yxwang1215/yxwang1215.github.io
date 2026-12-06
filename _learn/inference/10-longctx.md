---
title: 长上下文推理
dir: inference
order: 10
node: 长上下文推理
topics: [kvcache, serving]
cover: /images/learn/inference/prefill-cost.svg
lead: 上下文从 4K 到 128K 甚至 1M，推理的瓶颈也随之转移：prefill 的二次计算拉长首 token 延迟，KV 的显存和带宽压缩了并发和出字速度，重复处理同一份长文档又带来成本问题。这一篇把这三件事串起来。
goals:
  - 估算长 prompt 的 prefill 计算量，说出降低 TTFT 的手段。
  - 说明长上下文下 KV 对显存和 decode 带宽的影响，以及稀疏与压缩方案的取舍。
  - 解释上下文缓存的计费方式和复用的工程条件。
sections:
  - {t: "prefill 的二次计算成本、TTFT", id: prefill}
  - {t: "KV 显存与带宽；稀疏与压缩方案", id: kv}
  - {t: "上下文缓存（context caching）计费与复用", id: caching}
---

## prefill 的二次计算成本 {#prefill}

{% include learn-fig.html src="inference/prefill-cost" cap="<b>prefill 计算量随长度的变化。</b>线性层部分与长度成正比，注意力部分与长度的平方成正比；越长越由注意力主导。" %}

prefill 一个长度为 n 的 prompt：

- **线性层**：约 `2N × n` FLOPs（N 为参数量），与长度线性相关；
- **注意力**：每层 `QKᵀ` 和 `PV` 共约 `4 × n² × d` FLOPs（因果 mask 下约一半），总计约 `2 × L × n² × d`，与长度平方相关。

以 8B 模型（32 层，`d = 4096`）为例，注意力和线性层的计算量在 n ≈ 2N / (2·L·d) ≈ 60K 左右持平；到 128K 时注意力已经是线性层的两倍多。单张 H100 上 prefill 128K token 需要十几秒，用户要等很久才看到第一个字。

**降低 TTFT 的手段**：

- **前缀缓存**：同一份文档被多次提问时，只有第一次需要 prefill（见下文）；
- **并行 prefill**：上下文并行把序列切到多张卡上（ring attention、Ulysses），TTFT 近似按卡数缩短；
- **稀疏 prefill**：长序列的注意力矩阵高度稀疏。MInference 离线为每个头识别稀疏模式（A 形、竖线–斜线、块稀疏），在线根据少量 query 估计具体的稀疏索引，只计算重要的块，在 1M 长度上加速约 10 倍；
- **PD 分离与 chunked prefill**：不能减少计算，但能避免长 prefill 影响其他请求的 decode；
- **提示压缩**：在送进模型前删除不重要的 token（LLMLingua 系列）或文档片段，直接减少 n。

## KV 显存与带宽 {#kv}

长上下文下，KV 成为显存和带宽的主要消耗。以 Llama-3-70B 为例，128K 上下文的一个请求 KV 就有 40 GB。

**对显存的影响**：能同时容纳的请求数急剧下降，batch 变小，吞吐降低。

**对 decode 带宽的影响**：每一步 decode 都要读出全部 KV。当 KV 远大于权重时，每步的时间由 KV 读取主导：128K 上下文时，单请求每步要读 40 GB KV（对比 140 GB 的权重，TP=8 时每卡读 5 GB KV + 17.5 GB 权重），TPOT 明显变长；batch 增加时 KV 读取量线性增加，加 batch 不再“白送”吞吐。

### 稀疏与压缩方案

| 方案 | 代表方法 | 节省的 | 风险 / 代价 |
|:---|:---|:---|:---|
| 结构性压缩 | GQA、MLA、滑动窗口与全局层交替、线性注意力 / 状态空间混合层 | 显存和带宽，按固定比例 | 需要训练时采用 |
| KV 量化 | FP8、KIVI 2-bit | 显存和带宽 2–8 倍 | 极低 bit 时长文本检索类任务掉分 |
| KV 淘汰 | StreamingLLM、H2O、SnapKV、PyramidKV | 显存和带宽，按预算 | 丢弃的信息无法找回，多轮追问时出错 |
| 动态稀疏读取 | Quest、DeepSeek 稀疏注意力、NSA、MoBA | 带宽（每步只读 top-k 块） | KV 仍要存储；训练时采用的方法效果更好 |
| 卸载 | 把 KV 放到 CPU，按需取回（ShadowKV 等） | GPU 显存 | PCIe 带宽限制，需要预测要读哪些块 |

一个趋势是**模型结构层面解决**：Gemma 3 用 5:1 的局部/全局层比例，大部分层只缓存 1K 窗口；Qwen3-Next、Kimi Linear、MiniMax 等用线性注意力与全注意力混合，线性层的状态大小与长度无关；DeepSeek-V3.2 用训练过的稀疏注意力，每个 query 只读 2048 个 token。这些方法把长上下文的成本从模型设计上降下来，而不是在推理时事后压缩。

详细方法见 [KV Cache 篇]({{ '/interview/learn/inference/02-kvcache/' | relative_url }}#evict)。

## 上下文缓存 {#caching}

### 计费

各家 API 都提供了上下文缓存（prompt caching / context caching）：

- 命中缓存的输入 token 价格通常只有正常输入的 10%–50%；
- 有的需要显式创建缓存（并按存储时间收费），有的自动识别重复前缀；
- 缓存有存活时间（几分钟到一小时），过期后需要重新 prefill。

背后的成本逻辑：命中缓存省掉了 prefill 的计算，只需要从存储中加载 KV；但 KV 要占用显存或其他存储，所以要按时间或按写入收费。

### 复用的工程条件

- **前缀必须完全相同**：KV 只能按前缀复用，因为第 i 个位置的 K、V 依赖它之前的所有 token。中间改一个字，后面全部失效。所以要把稳定的内容（系统提示、工具定义、长文档）放在前面，把变化的内容（用户问题、时间戳）放在后面；
- **块对齐**：vLLM 的哈希块按块（16 token）命中，不足一块的尾部不能复用；
- **路由亲和**：多实例部署时，同一个前缀的请求要发到同一个实例（或者用分布式 KV 池共享），否则命中率很低；
- **存储层级**：GPU 显存放最热的，CPU 内存和 SSD 放次热的（Mooncake、LMCache），加载比重算快；
- **Agent 场景**：Agent 每一轮都在上一轮的上下文后面追加内容，前缀天然稳定，缓存命中率可以很高。所以 Agent 的上下文工程要避免修改历史（比如不要在开头插入动态信息），以保持缓存可用。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
prefill 线性层 `2N·n`、注意力约 `2L·n²·d`，8B 模型在 60K 左右注意力开始主导；降 TTFT 用前缀缓存、上下文并行、稀疏 prefill（MInference）、提示压缩。长上下文 decode 的瓶颈变成读 KV，加 batch 不再白送；用 GQA/MLA/混合注意力、KV 量化、淘汰、动态稀疏读取、卸载。上下文缓存只能复用完全相同的前缀，要把稳定内容放前面，并做路由亲和。
</div>
