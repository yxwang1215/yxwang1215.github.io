---
title: 经典模型结构对比
dir: foundations
order: 8
node: 经典模型结构对比（能讲出差异）
topics: [arch-compare]
cover: /images/learn/foundations/arch-compare.svg
lead: 从 GPT-2 到 DeepSeek-V3，宏观结构没变，改动集中在四个位置：归一化、位置编码、FFN、注意力。把每个改动和它要解决的问题对上，比背配置表有用得多。
goals:
  - 按“改了什么 → 解决什么”讲出 GPT、Llama、Qwen、Mistral、DeepSeek、Gemma 的结构差异。
  - 说出 DeepSeek-V3 的四个关键设计和 Qwen3 相对 Qwen2.5 的改动。
  - 能精确计算 Llama-2-7B 的参数量。
sections:
  - {t: "GPT-2/3：Pre-LN、可学习位置、GeLU", id: gpt}
  - {t: "Llama 1/2/3：RMSNorm、RoPE、SwiGLU、GQA（L2-70B 起）、128K 词表（L3）", id: llama}
  - {t: "Qwen 系列：QKV bias（Qwen2）、GQA、大词表；Qwen3 去掉 QKV bias、加 QK-Norm，有 MoE 版本", id: qwen}
  - {t: "Mistral / Mixtral：滑动窗口、MoE 8×top-2", id: mistral}
  - {t: "DeepSeek-V2/V3：MLA + DeepSeekMoE（细粒度 + 共享专家）、MTP（V3）", id: deepseek}
  - {t: "Gemma：多头/多查询、logit soft-capping、局部-全局交替注意力", id: gemma}
---

{% include learn-fig.html src="foundations/arch-compare" cap="<b>一张表看演化。</b>绿色格子是相对 GPT-2 的改动。几乎所有改动都落在归一化、位置、FFN、注意力这四列。" %}

## GPT-2/3 {#gpt}

GPT-2（2019）是现代 decoder-only 的起点，相对原始 Transformer 改了两处：

- **Pre-LN**：LayerNorm 挪到子层之前，并在最后一层之后加一个 Final LN。这让 48 层的 GPT-2 XL 能稳定训练。
- **可学习绝对位置 embedding**，最长 1024；激活用 **GeLU**；输入输出 embedding 共享。

GPT-3（2020）结构基本一样，扩到 175B，并在部分层用了稀疏注意力的交替模式。它的贡献不是结构，而是证明了规模本身带来 in-context learning。

## Llama 1/2/3 {#llama}

Llama（2023）把几篇论文里各自验证过的改进组合在一起，成为此后开源模型的事实标准：

| 改动 | 来源 | 解决什么 |
|:---|:---|:---|
| RMSNorm（Pre-Norm） | Zhang & Sennrich 2019 | 更快，稳定性同 Pre-LN |
| RoPE | 苏剑林 2021 | 相对位置、便于外推 |
| SwiGLU | Shazeer 2020 | 同参数量下效果更好 |
| 去掉所有 bias | PaLM | 训练更稳定 |

- **Llama 2**：上下文从 2K 到 4K；**70B 开始用 GQA**（8 个 KV 头），为推理省 KV cache。
- **Llama 3**：词表从 SentencePiece 的 32K 换成基于 tiktoken 的 **128K** BPE，英文压缩率提升约 15%；**全系 GQA**；RoPE base 调到 50 万；8K 上下文，3.1 扩到 128K；训练数据 15T token。

### Llama-2-7B 参数量精算

`d = 4096`，`L = 32`，`d_ff = 11008`，`V = 32000`，MHA，不共享 embedding：

- 每层注意力：`4 × 4096² = 67,108,864`
- 每层 FFN：`3 × 4096 × 11008 = 135,266,304`
- 每层两个 RMSNorm：`2 × 4096 = 8,192`
- 32 层合计：`32 × 202,383,360 = 6,476,267,520`
- embedding + LM Head：`2 × 32000 × 4096 = 262,144,000`
- Final Norm：`4096`

总计 **6,738,415,616**，即常说的 6.74B。

## Qwen 系列 {#qwen}

- **Qwen2 / 2.5**：Llama 式结构，加上 **QKV 投影带 bias**（官方认为有助于长度外推）；全系 GQA；词表约 **15.2 万**，对中文和代码压缩率高；小模型使用 tied embedding。
- **Qwen3**：去掉 QKV bias，引入 **QK-Norm** 稳定训练；同时发布稠密模型和 MoE 模型（如 30B-A3B、235B-A22B，128 个专家激活 8 个，不设共享专家）；在一个模型里同时支持“思考模式”和“非思考模式”，用 chat template 里的开关控制。

面试时“Qwen3 相比 Qwen2.5 改了什么”是常见问题：结构上是 **去 QKV bias + 加 QK-Norm + MoE 版本**，训练上是更多数据（36T token）、更长上下文、思考/非思考融合的后训练流程。

## Mistral / Mixtral {#mistral}

- **Mistral 7B**：GQA + **滑动窗口注意力**（窗口 4096）。每层只看最近 4096 个 token，但 32 层叠起来理论感受野约 13 万。KV cache 用环形缓冲区，大小固定。
- **Mixtral 8×7B**：把每层 FFN 换成 **8 个专家、每 token 选 top-2**。总参数 47B（注意力层共享，所以不是 56B），每 token 激活约 13B，推理成本接近 13B 稠密模型，效果对标 Llama 2-70B。它是第一个被广泛使用的开源 MoE。

## DeepSeek-V2/V3 {#deepseek}

DeepSeek 在注意力和 FFN 上都做了自己的设计，是面试中出现频率最高的“公司技术报告题”。

1. **MLA**（V2 起）：KV 联合压缩到 512 维 latent，加 64 维解耦 RoPE key，KV cache 比 MHA 小一个数量级以上，详见注意力篇。
2. **DeepSeekMoE**：
   - **细粒度专家**：把一个大专家拆成多个小专家，激活更多个（V3：256 个路由专家，每 token 选 8 个），组合更灵活；
   - **共享专家**：1 个专家每个 token 都过，负责通用知识，让路由专家专注于差异化知识。
3. **无辅助损失的负载均衡**（V3）：给每个专家一个偏置项，只用于路由选择、不参与加权；某个专家负载过高就调低它的偏置。避免了辅助损失对主任务的干扰。
4. **MTP**（V3）：额外预测下一个之后的 token，训练信号更密；推理时可用作投机解码。
5. **FP8 混合精度训练**：首个在超大规模上验证 FP8 训练的公开报告。

V3 总参数 671B、每 token 激活约 37B，训练成本约 278.8 万 H800 GPU 小时。

## Gemma {#gemma}

- **Gemma 1**：7B 用多头注意力，2B 用**多查询注意力**（MQA）；GeGLU；256K 大词表；tied embedding；embedding 输出乘 `√d` 做缩放。
- **Gemma 2**：
  - **局部-全局交替注意力**：一层 4096 窗口的滑动窗口注意力，一层全局注意力，交替排列，KV cache 减半；
  - **logit soft-capping**：注意力 logits 上限 50，最终 logits 上限 30；
  - 每个子层前后各一个 RMSNorm；小模型用知识蒸馏训练。
- **Gemma 3**：局部:全局 提到 5:1、局部窗口缩到 1024，长上下文 KV cache 大幅下降；用 QK-Norm 取代 soft-capping；加入视觉编码器。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试答题模板</span>
被问“X 模型的结构特点”时，按四列回答：**归一化**（RMSNorm、Pre/Sandwich、QK-Norm）→ **位置**（RoPE base、窗口）→ **FFN**（SwiGLU、MoE 配置）→ **注意力**（GQA/MLA/局部全局），每条后面跟一句“为了解决什么”。最后补训练层面的亮点（MTP、FP8、数据量）。
</div>
