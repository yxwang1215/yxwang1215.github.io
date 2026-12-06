---
title: 模态连接
dir: multimodal
order: 2
node: 模态连接
topics: [vlm]
cover: /images/learn/multimodal/vlm-arch.svg
lead: 视觉编码器和语言模型各自训练好以后，要用一个连接器把视觉特征送进 LLM。连接器的选择决定了视觉 token 的数量、LLM 是否需要改结构、训练是否会损伤文本能力。这一篇比较四种方案：MLP 投影、重采样器、交叉注意力和早融合。
goals:
  - 说清 LLaVA 式 MLP 投影为什么成为主流。
  - 讲清 Q-Former 与 Perceiver Resampler 的原理和优缺点。
  - 比较交叉注意力注入与拼接为 token 序列两种方式。
  - 说明“原生多模态”的两种含义：离散图像 token 的早融合，与从预训练开始就联合训练。
sections:
  - {t: "线性/MLP 投影（LLaVA）", id: mlp}
  - {t: "重采样器：Q-Former（BLIP-2）、Perceiver Resampler（Flamingo）", id: resampler}
  - {t: "交叉注意力注入（Flamingo、Llama 3.2-Vision）vs 拼接为 token 序列", id: xattn}
  - {t: "原生多模态（早融合，单一 Transformer 处理离散化图像 token）", id: native}
---

{% include learn-fig.html src="multimodal/vlm-arch" cap="<b>VLM 的三段式结构。</b>视觉编码器、连接器、语言模型；连接器的四种常见形式各有取舍。" %}

## MLP 投影 {#mlp}

LLaVA 的做法最简单：ViT 输出的每个 patch 特征经过一个投影层，变成和 LLM 词嵌入同维度的向量，直接作为“视觉 token”插入文本序列中。LLaVA 第一版用一个线性层，LLaVA-1.5 改成两层 MLP（中间加 GELU），效果明显提升。

```python
class Projector(nn.Module):
    def __init__(self, d_vis, d_llm):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(d_vis, d_llm), nn.GELU(), nn.Linear(d_llm, d_llm))
    def forward(self, patches):          # [B, N_patch, d_vis] → [B, N_patch, d_llm]
        return self.net(patches)
```

为什么成为主流：

- **信息无损**：每个 patch 都保留下来，由 LLM 自己的注意力决定看哪里。
- **简单、好训**：参数少，第一阶段只训投影层就能完成对齐。
- **扩展靠 LLM**：LLM 越强，整体效果越好，不需要在连接器上做复杂设计。

缺点是 token 数等于 patch 数，高分辨率时序列很长。现在的做法是在投影前先做 2×2 合并（pixel shuffle 或拼接相邻 4 个 patch），把 token 数降到四分之一，Qwen-VL 系列、InternVL 都这样做。

## 重采样器 {#resampler}

重采样器用一组**固定数量的可学习查询**通过交叉注意力“读取”视觉特征，无论输入多少 patch，输出 token 数都固定：

- **Q-Former**（BLIP-2）：32 个查询，结构是一个小型 BERT，查询之间做自注意力，并与图像特征做交叉注意力。它单独预训练，用三个目标让查询提取与文本相关的视觉信息：图文对比（ITC）、图文匹配（ITM）、基于图像的文本生成（ITG）。
- **Perceiver Resampler**（Flamingo）：64 个潜变量查询，经过几层交叉注意力和前馈层得到固定长度的输出，也能处理视频的多帧输入。

优点是 token 数少且固定，推理成本低。缺点是**有损压缩**：32 或 64 个 token 很难保留 OCR、图表、计数需要的细节，而且压缩过程与问题无关（Q-Former 的查询在看到问题之前就确定了）。LLaVA-1.5 等工作表明，在数据充足时简单的 MLP 效果更好，因此新模型基本不再使用 Q-Former。不过“用少量查询做压缩”的思路在视频、长上下文场景仍然常见。

## 交叉注意力注入 vs 拼接 {#xattn}

| | 交叉注意力注入 | 拼接为 token 序列 |
|---|---|---|
| 做法 | 在 LLM 层之间插入新的交叉注意力层，文本 token 作为 Q，视觉特征作为 K/V | 视觉 token 和文本 token 拼成一个序列，用 LLM 原有的自注意力处理 |
| 代表 | Flamingo、Llama 3.2-Vision | LLaVA、Qwen-VL、InternVL 及绝大多数开源 VLM |
| 序列长度 | 视觉特征不占 LLM 的序列长度 | 视觉 token 占用上下文，高分辨率时很长 |
| 文本能力 | LLM 原参数可以冻结，文本能力不受影响 | 需要训练 LLM，可能损伤文本能力，需混入纯文本数据 |
| 新增参数 | 较多（每隔几层一个交叉注意力层） | 只有投影层 |
| 融合深度 | 只在插入的层交互 | 每一层都可以充分交互 |

Flamingo 的交叉注意力层输出乘以 `tanh(α)`，α 初始化为 0，所以训练开始时模型和原 LLM 完全一样，再逐渐引入视觉信息。Llama 3.2-Vision 同样冻结 LLM、只训练视觉编码器和适配层，以保证纯文本能力不变，可以直接替换原文本模型。

拼接方式虽然要训练 LLM，但视觉和文本在每层都能充分交互，加上简单易扩展，成为主流。

## 原生多模态 {#native}

“原生多模态”有两种含义，面试时要先说清楚：

1. **离散 token 早融合**：用 VQ 类的图像 tokenizer 把图像变成离散 token（如 Chameleon 把 512×512 的图像编码成 1024 个 token，码本大小 8192），和文本 token 共用一个词表，单一 Transformer 从头开始对交错的图文序列做下一个 token 预测。好处是理解和生成用同一个模型、同一个目标；代价是离散化丢失细节，理解能力通常不如连续特征的 VLM，训练稳定性也更难（Chameleon 为此加了 QK-Norm 等改动）。Emu3 等工作沿这一路线发展。
2. **从预训练开始联合训练**：视觉仍然用连续特征（经过编码器），但不是“先有文本 LLM 再接视觉”，而是在预训练阶段就把大量图文交错数据和纯文本数据一起训练。Gemini、Llama 4 等称为原生多模态的模型属于这一类。好处是视觉和语言能力一起成长，避免后接视觉时损伤文本能力。

理解与生成统一的更多讨论见“生成与统一模型”一篇。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
MLP 投影（LLaVA）把每个 patch 映射到 LLM 词嵌入空间，信息无损、简单好训，是主流，配合 2×2 合并控制 token 数。重采样器（Q-Former 32 个查询、Perceiver 64 个）输出固定少量 token，成本低但有损且与问题无关，细粒度任务吃亏，数据充足时不如 MLP。交叉注意力注入（Flamingo、Llama 3.2-V）不占序列长度、可冻结 LLM 保住文本能力，用零初始化的 tanh 门控；拼接方式每层充分交互，成为主流但需混纯文本数据。原生多模态有两种含义：离散图像 token 早融合（Chameleon、Emu3）和预训练阶段就联合训练（Gemini、Llama 4）。
</div>
