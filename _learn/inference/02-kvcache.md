---
title: KV Cache
dir: inference
order: 2
node: KV Cache
topics: [kvcache]
cover: /images/learn/inference/paged.svg
lead: KV cache 用显存换计算，是 decode 能做到“每步只算一个 token”的前提；它也是长上下文和高并发推理里最大的显存消耗。这一篇从大小公式算起，讲 PagedAttention 和前缀缓存怎么管理它，再讲压缩它的四条路线：结构、量化、淘汰、卸载。
goals:
  - 写出 KV cache 大小公式，现场算出任意模型在给定长度和并发下的 KV 占用。
  - 说清 PagedAttention 的块表、按需分配、写时复制，以及两种前缀缓存的实现。
  - 对比结构性压缩、KV 量化、KV 淘汰、分层卸载的原理与代价。
sections:
  - {t: "原理：缓存历史 K/V，避免重复计算", id: principle}
  - {t: "大小公式 `2·L·n_kv·d_head·bytes·seq·batch`；具体模型计算", id: size}
  - {t: "显存管理", id: memory}
  - {t: "结构性压缩：MQA/GQA/MLA、跨层共享 KV（CLA）、滑动窗口层", id: structure}
  - {t: "KV 量化：FP8、INT8、INT4/2-bit（KIVI：K per-channel、V per-token）", id: quant}
  - {t: "KV 淘汰与选择", id: evict}
  - {t: "卸载与分层存储：GPU → CPU → SSD → 远端（Mooncake、LMCache）", id: offload}
---

## 原理 {#principle}

因果注意力中，位置 t 的输出只依赖位置 `≤ t` 的 K、V，而且这些 K、V 一旦算出就不会再变（后面的 token 不影响前面）。所以生成第 t+1 个 token 时，前 t 个位置的 K、V 可以直接复用：

- **没有 KV cache**：每一步都要把整个序列重新过一遍模型，生成 n 个 token 的总计算量是 `O(n²)` 次前向的规模；
- **有 KV cache**：每一步只为新 token 计算 Q、K、V，新的 K、V 追加到缓存，Q 和全部缓存的 K、V 做注意力。线性层的计算量从每步 `O(t)` 个 token 降到 1 个 token。

只缓存 K、V 不缓存 Q：历史位置的 Q 在后续步骤中再也用不到。

## 大小公式 {#size}

$$\text{KV 字节} = 2 \times L \times n_{kv} \times d_{head} \times \text{bytes} \times \text{seq} \times \text{batch}$$

2 是 K 和 V 两份；`L` 是层数；`n_kv` 是 KV 头数（GQA 下小于 query 头数）；`bytes` 是每个元素的字节数（BF16 为 2）。

{% include learn-fig.html src="inference/kv-size" cap="<b>每个 token 的 KV 大小。</b>从 MHA 到 GQA 再到 MLA，同样长度下 KV 显存差了将近一个数量级。" %}

**例**：Llama-3-70B（80 层，8 个 KV 头，`d_head = 128`），BF16：

- 每 token：`2 × 80 × 8 × 128 × 2 = 327,680 B ≈ 320 KB`；
- 一个 32K 上下文的请求：`320 KB × 32768 ≈ 10 GB`；
- 并发 16 个这样的请求：160 GB，超过了权重本身（140 GB）。

**DeepSeek-V3（MLA）**：每层只缓存 512 维的压缩潜向量和 64 维的解耦 RoPE 键，`(512 + 64) × 2 B × 61 层 ≈ 69 KB/token`，比同规模 GQA 模型小数倍。

## 显存管理 {#memory}

### 连续预分配的问题

早期框架（如 FasterTransformer、HF）为每个请求按**最大长度**预留一段连续显存。问题：

- **内部碎片**：预留 4K，实际只生成了 200 个 token，剩下的空间浪费；
- **外部碎片**：请求长短不一，释放后留下大小不一的空洞，新请求放不进去；
- vLLM 论文测得，这种方式下 KV cache 的有效利用率只有 20%–40%。

### PagedAttention：block、块表、按需分配、写时复制

{% include learn-fig.html src="inference/paged" cap="<b>PagedAttention。</b>每个请求的 KV 被切成固定大小的块，块表记录逻辑块到物理块的映射；相同前缀的请求可以共享物理块。" %}

借鉴操作系统的虚拟内存分页：

- **block**：KV cache 按固定 token 数（vLLM 默认 16）分块，所有块大小相同，从一个全局的物理块池中分配；
- **块表**：每个请求维护一张表，记录它的第 i 个逻辑块对应哪个物理块。注意力 kernel 按块表间接寻址，读取不连续的物理块；
- **按需分配**：请求每写满一个块才分配下一个，浪费只出现在最后一个未满的块里（平均半个块）；
- **写时复制**：并行采样（n > 1）或 beam search 时，多个序列共享 prompt 的物理块（引用计数 > 1）。某个序列要往共享块里写时，才复制出一个新块。

效果：KV 利用率接近 100%，同样显存下能放的请求数大幅增加，吞吐提升 2–4 倍。

### 前缀缓存

很多请求共享相同的前缀：系统提示、few-shot 示例、多轮对话的历史、Agent 反复使用的工具描述。前缀缓存让请求结束后它的 KV 不立刻释放，下一个相同前缀的请求直接复用，跳过这部分 prefill。

- **哈希块（vLLM APC）**：每个满块的 key 是 `hash(父块的哈希, 本块的 token)`，在一个哈希表里查找。新请求从头逐块计算哈希、查表，命中的块直接引用。实现简单，只能按整块命中；
- **基数树（SGLang RadixAttention）**：把所有缓存的 token 序列组织成一棵基数树，新请求沿树匹配最长公共前缀（可以到 token 级）。树结构天然支持分支（多轮对话、并行采样）；
- **LRU 淘汰**：显存不足时优先淘汰最久未使用、且当前没有请求引用的块（基数树中从叶子开始淘汰）。

前缀缓存命中率是线上服务的重要指标。为了提高命中率，路由层要做**前缀亲和**：相同前缀的请求尽量发到同一个实例。

## 结构性压缩 {#structure}

从模型结构上减少需要缓存的东西，需要在训练时就采用（或通过上训练转换）。

| 方法 | 做法 | KV 缩减 |
|:---|:---|:---|
| MQA | 所有 query 头共享 1 组 K、V | `n_head` 倍；质量下降明显 |
| GQA | query 头分成 g 组，每组共享 1 组 K、V | `n_head / n_kv` 倍（Llama-3：64/8 = 8 倍）；质量接近 MHA |
| MLA | K、V 由一个低维潜向量 `c` 经上投影得到，只缓存 `c`；上投影矩阵在推理时吸收进 Q 和输出投影 | DeepSeek-V2 报告比 MHA 小 93%；质量不降 |
| CLA（跨层共享） | 相邻几层共享同一份 K、V | 共享层数倍；需要训练时就这样设计 |
| 滑动窗口层 | 部分层只看最近 W 个 token（Gemma 2/3、Mistral），这些层只缓存 W 个位置 | 与上下文长度无关；常和全局注意力层交替使用 |

结构细节见[架构基础 · 注意力机制]({{ '/interview/learn/foundations/02-attention/' | relative_url }})。

### 2026：混合 / 稀疏注意力下多种 cache 共存

新结构让同一个模型里出现多种形态的 cache：全注意力层的 KV 随长度增长，线性注意力层只有固定大小的**递归状态**，滑窗层只保留窗口，压缩 / 稀疏注意力层存压缩后的 KV 和**索引器 cache**。分页分配器原本假设所有层的 block 形状一致，现在需要按类型分池或用统一的页抽象（vLLM 的 hybrid KV cache manager）；不同 cache 还可以用不同精度（DeepSeek-V4 在 vLLM 中注意力 cache 用 FP8、索引器 cache 用 FP4）。

带来的新问题：前缀缓存只能在保存过递归状态的位置命中；投机解码拒绝草稿时，KV 只需丢掉末尾，而递归状态已被更新，需要保存每步状态或重新计算。

## KV 量化 {#quant}

把缓存的 K、V 存成低精度，读取时再反量化。

- **FP8（E4M3）**：精度损失很小，vLLM、TensorRT-LLM 直接支持，KV 显存减半。在 H100 等支持 FP8 的卡上，注意力可以直接在 FP8 上计算；
- **INT8**：按 token 或按头设置 scale，效果和 FP8 接近；
- **INT4 / 2-bit**：需要更精细的设计。

{% include learn-fig.html src="inference/kivi" cap="<b>KIVI 的发现：</b>Key 有少数离群通道，适合按通道量化；Value 没有，适合按 token 量化。" %}

**KIVI** 的观察：

- **Key** 的不同通道量级差异很大，少数通道持续出现很大的值（和 RoPE 的频率有关）。如果按 token 量化，一个 token 的所有通道共享一个 scale，离群通道会把 scale 撑大，其他通道的精度被压没。所以 K **按通道量化**：沿 token 方向分组，同一通道共享 scale；
- **Value** 没有这种通道离群，而注意力的输出是 V 按注意力权重的加权和，误差按 token 影响结果。所以 V **按 token 量化**；
- 按通道量化需要攒够一组 token 才能算 scale，所以最近的 R 个 token 保留全精度（残差窗口），攒满后再量化。

KIVI 在 2-bit 下质量损失很小，KV 显存降到约 1/8。其他工作（KVQuant、QServe 等）用了非均匀量化、离群值单独保存、量化前做 RoPE 之前的 Key 等技巧。

## KV 淘汰与选择 {#evict}

{% include learn-fig.html src="inference/kv-evict" cap="<b>不同淘汰策略在相同预算下保留的位置。</b>绿色为保留的 token。" %}

只保留一部分 token 的 KV。

### 查询无关

- **StreamingLLM**：发现前几个 token 会吸收大量注意力（**attention sink**），即使它们没有语义。只保留开头的 4 个 sink token 加最近的一个窗口，就能让模型在无限长的流式输入上保持稳定的困惑度；但窗口外的信息完全丢失；
- **H2O（Heavy-Hitter Oracle）**：按每个 token 累计获得的注意力分数排序，保留“重量级” token 加最近的窗口；
- **TOVA**：每一步用当前 query 的注意力分数决定淘汰哪个 token，只保留分数最高的。

### 查询相关

- **SnapKV**：prefill 结束时，用 prompt 末尾一个“观察窗口”（通常就是用户的问题）对前文的注意力来打分，按头选出每个头最关注的位置，配合池化保留相邻的 token。对长文档问答非常有效；
- **PyramidKV**：观察到浅层的注意力分散、深层集中，所以浅层分配较多预算、深层较少，总预算不变。

### 动态稀疏读取

不删除任何 KV（全部保留在显存或卸载到 CPU），每一步只**读取**一部分：

- **Quest**：每个页（块）记录 K 在每个维度上的最大最小值，用当前 query 估计每个页的注意力上界，只读 top-k 个页；
- **NSA（Native Sparse Attention）、MoBA**：在训练时就采用块稀疏注意力，模型学会自己选块，推理时天然稀疏；
- **DeepSeek 稀疏注意力**（V3.2）：用一个轻量的“索引器”给每个历史 token 打分，选 top-k 个 token 做注意力。

### 风险

淘汰类方法在单轮“读长文、答一个问题”时效果很好，但在**多轮对话或后续追问**中，被丢掉的信息可能恰好是下一个问题需要的。查询相关的方法尤其如此：它按第一个问题选了 token，第二个问题问的是别处。动态稀疏读取不删数据，所以没有这个问题，代价是 KV 仍然占用存储。

## 卸载与分层存储 {#offload}

把 KV 放进更大但更慢的存储层级：

| 层级 | 容量 | 带宽（量级） |
|:---|:---|:---|
| GPU HBM | 80–192 GB | 3–8 TB/s |
| CPU DRAM | 1–2 TB | PCIe 5.0 ×16 约 64 GB/s |
| 本地 SSD | 数十 TB | 数 GB/s |
| 远端（RDMA 存储池） | 几乎无限 | 取决于网络，200–400 Gb/s 级 |

主要用途是**前缀缓存的扩容**：GPU 里装不下的历史 KV 存到 CPU 或 SSD，下次命中时加载回来，比重新 prefill 快（加载是读带宽，prefill 是大量计算）。

- **Mooncake**（Kimi 的服务架构）：以 KVCache 为中心，把集群中所有机器的 CPU 内存和 SSD 组成一个分布式 KV 存储池；prefill 实例算好的 KV 存进池子，decode 实例和后续请求从池子里取。论文报告在真实负载下显著提升了吞吐；
- **LMCache**：可以接到 vLLM 上的 KV 缓存层，支持 CPU、磁盘、远端存储，以及跨实例共享 KV。

关键是让加载和计算重叠：按层流水加载（第 i 层在计算时，第 i+1 层的 KV 已经在传输）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
KV 大小 = `2·L·n_kv·d_head·bytes·seq·batch`，70B GQA 每 token 320 KB，32K 上下文一个请求 10 GB。PagedAttention 按块分配 + 块表寻址 + 写时复制，利用率接近 100%；前缀缓存有哈希块（vLLM）和基数树（SGLang）两种，LRU 淘汰。压缩四条路：结构（GQA/MLA/CLA/滑窗）、量化（FP8；KIVI 的 K 按通道、V 按 token）、淘汰（StreamingLLM、H2O、SnapKV，多轮有风险）、卸载（Mooncake、LMCache）。
</div>
