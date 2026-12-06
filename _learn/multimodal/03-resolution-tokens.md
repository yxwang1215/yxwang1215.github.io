---
title: 分辨率与视觉 token
dir: multimodal
order: 3
node: 分辨率与视觉 token
topics: [vlm, encoder]
cover: /images/learn/multimodal/token-count.svg
lead: VLM 的效果和成本在很大程度上由“给多少像素、变成多少 token”决定。分辨率不够，小字和细节就看不清；token 太多，prefill 变慢、显存吃紧。这一篇讲三种分辨率处理方式、token 数怎么算，以及合并和剪枝两类压缩方法各自的适用范围。
goals:
  - 比较固定分辨率、AnyRes 切图、原生动态分辨率三种方式。
  - 给定图像尺寸和模型配置，算出视觉 token 数。
  - 说清 pixel shuffle、池化、ToMe 等合并方法的原理。
  - 了解 token 剪枝的几类打分方法，以及它们在细粒度任务上的局限。
sections:
  - {t: "固定分辨率 vs AnyRes 切图 vs 原生动态分辨率", id: res}
  - {t: "token 数计算：`(H/patch)·(W/patch)` 再经合并", id: count}
  - {t: "token 合并：2×2 pixel shuffle、池化、ToMe", id: merge}
  - {t: "token 剪枝：注意力打分、多样性选择、问题相关选择、LLM 内逐层丢弃", id: prune}
  - {t: "细粒度任务（OCR、图表、计数）对压缩的敏感性", id: fine}
---

## 三种分辨率处理方式 {#res}

| 方式 | 做法 | 代表 | 优点 | 缺点 |
|---|---|---|---|---|
| 固定分辨率 | 所有图缩放（或填充）到固定正方形 | LLaVA-1.5（336×336） | 简单，token 数固定 | 小字看不清，长宽比失真 |
| AnyRes 切图 | 按宽高比选择网格，把大图切成若干固定大小的子图，外加一张缩略图 | LLaVA-NeXT、InternVL（448 子图，1–12 块 + 缩略图） | 复用固定分辨率的 ViT，支持高分辨率 | 子图边界会切断物体和文字，子图之间缺少交互 |
| 原生动态分辨率 | 按原尺寸（对齐到 patch 的倍数）直接切 patch，ViT 支持任意网格 | Qwen2-VL 及之后、SigLIP 2 NaFlex | 不失真、不切断，token 数随内容变化 | 需要 ViT 支持（2D RoPE、窗口注意力），batch 内长度不一 |

无论哪种方式，都要设置**最小和最大像素数**：太小的图放大到下限，太大的图缩小到上限，以控制 token 数。

## token 数计算 {#count}

{% include learn-fig.html src="multimodal/token-count" cap="<b>token 数计算示例。</b>1344×1344 的图像在 Qwen2-VL 中：14 像素一个 patch 得到 96×96 个，2×2 合并后为 48×48 = 2304 个视觉 token。" %}

基本公式：`token 数 = (H/patch) × (W/patch) ÷ 合并倍数`。几个常见配置：

- **LLaVA-1.5**：336×336，patch 14 → 24×24 = **576** 个 token，不合并。
- **Qwen2-VL / Qwen2.5-VL**：patch 14，2×2 合并，每个 token 对应 28×28 像素。1344×1344 → 96×96 个 patch → **2304** 个 token；1920×1080 先对齐到 28 的倍数（约 1932×1092）→ 69×39 = 2691 个 token。
- **InternVL**：每个 448×448 子图 → 32×32 = 1024 个 patch → pixel shuffle（0.5 倍）后 **256** 个；一张图切 6 块加 1 张缩略图，就是 7×256 = 1792 个。
- **视频**：Qwen2-VL 还会把相邻 2 帧合并（时间维度 patch 为 2），所以每 2 帧才产生一份 token。

再加上图像起止标记等特殊 token。估算 prefill 成本时注意，注意力的计算量随序列长度平方增长，高分辨率多图时增长很快。

## token 合并 {#merge}

合并是把相邻或相似的 token 并成一个，信息被**压缩**而不是丢弃：

- **2×2 pixel shuffle / 拼接合并**：把 2×2 邻域的 4 个特征在通道维拼起来（4D 维），再用 MLP 投影到 LLM 维度。token 数变为 1/4，信息基本保留在更宽的通道里。Qwen-VL、InternVL 的标准做法。
- **池化**：对相邻 token 做平均或双线性插值，最简单，但会丢失细节。常用于视频帧（LLaVA-Video 等），因为视频对单帧细节的要求较低。
- **ToMe（Token Merging）**：在 ViT 内部，每层把 token 分成两组，按相似度为一组中的每个 token 在另一组找最相似的匹配，合并相似度最高的 r 对。它是无需训练的“软”合并，相似的背景 token 被合并，前景细节保留得更多。

合并通常需要在训练时就使用，模型才能学会读取合并后的特征。

## token 剪枝 {#prune}

剪枝直接丢掉被认为不重要的 token，大多是训练无关（training-free）的推理加速方法，按打分方式分为：

- **注意力打分**：用 [CLS] token 对 patch 的注意力（ViT 侧），或 LLM 浅层里文本 token 对视觉 token 的注意力（LLM 侧）衡量重要性。FastV 发现第 2 层之后视觉 token 获得的注意力很少，于是在那里丢掉一半。问题是注意力分数有位置偏置（偏向序列末尾的 token），也和 FlashAttention 不兼容（需要显式算出注意力矩阵）。
- **多样性选择**：不看重要性，而是选出彼此差异最大的一组 token 覆盖整张图（如 DivPrune 的最大最小距离、DPP 类方法）。在高剪枝率下往往比注意力打分更稳。
- **问题相关选择**：根据文本问题选择相关的区域，例如用文本与视觉特征的相似度打分，或把问题相关性与多样性结合（CDPruner 的条件 DPP）。
- **LLM 内逐层丢弃**：随着层数加深逐步减少视觉 token（PyramidDrop 等），浅层保留全部信息，深层只保留少量。

评测剪枝方法要看**端到端延迟**，而不只是 token 数或 FLOPs：打分本身有开销，且 prefill 之外的解码阶段受益有限。

## 细粒度任务对压缩的敏感性 {#fine}

不同任务对压缩的容忍度差别很大：

- **通用 VQA、描述**：只保留 10%–25% 的视觉 token，准确率常常只下降很少，说明视觉 token 有大量冗余。
- **OCR、文档、图表**：信息密集地分布在整张图上，每个文字区域都可能是答案。压缩到 25% 以下时 DocVQA、ChartQA、TextVQA、OCRBench 往往明显下降。
- **计数、定位**：需要每个实例的空间信息，合并会把相邻的物体合在一起，剪枝会漏掉部分实例。

因此报告压缩方法时，要把文档 / OCR 类基准单独列出，不能只看通用基准的平均分。实际系统常按任务调整：文档类保留高分辨率和全部 token，通用对话可以压缩。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
三种分辨率方式：固定分辨率简单但小字看不清；AnyRes 切子图 + 缩略图，复用固定 ViT 但切断物体；原生动态分辨率（Qwen2-VL 起）按原宽高比切 patch，需要 2D RoPE 等支持；都要设像素上下限。token 数 = (H/patch)(W/patch)/合并倍数：LLaVA-1.5 为 576，Qwen2-VL 每 28×28 像素一个 token（1344² → 2304），InternVL 每个 448 子图 256 个。合并（pixel shuffle、池化、ToMe）压缩信息，需训练时使用；剪枝（注意力打分、多样性、问题相关、逐层丢弃）多为训练无关，要看端到端延迟。OCR、图表、计数对压缩最敏感，通用 VQA 冗余大。
</div>
