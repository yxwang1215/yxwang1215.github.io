---
title: 视觉编码器
dir: multimodal
order: 1
node: 视觉编码
topics: [encoder, vlm]
cover: /images/learn/multimodal/clip-siglip.svg
lead: 视觉编码器决定了 VLM 能“看到”什么。这一篇从 ViT 的输入处理讲起，再讲两类预训练方式：对比学习（CLIP、SigLIP）让特征和语言对齐，自监督（MAE、DINOv2）让特征保留更多空间细节。最后讲现代 VLM 怎么让 ViT 处理任意分辨率。
goals:
  - 说清 ViT 如何把图像变成 token 序列，以及位置编码的几种做法。
  - 写出 CLIP 的 InfoNCE 损失，解释 SigLIP 为什么改用 sigmoid、带来了什么好处。
  - 说明对比学习特征与自监督特征的差异，以及 VLM 为什么常把两者结合。
  - 讲清原生分辨率 ViT 和窗口注意力解决的问题。
sections:
  - {t: "ViT：patch embedding、[CLS] token、位置编码（可学习、2D RoPE）", id: vit}
  - {t: "对比学习预训练：CLIP（InfoNCE）、SigLIP（sigmoid 损失）、EVA-CLIP", id: contrastive}
  - {t: "自监督：MAE、DINOv2；高分辨率与细粒度特征", id: ssl}
  - {t: "原生分辨率 ViT 与窗口注意力", id: native}
---

## ViT 的输入处理 {#vit}

ViT 把图像当作一个“由小块组成的句子”：

1. **patch embedding**：把 `H×W` 的图像切成 `P×P` 的小块（常见 P = 14 或 16），每块展平后经一个线性层映射到 D 维。实现上等价于一个卷积核大小和步长都为 P 的 `Conv2d`。224×224 的图、P = 16，得到 14×14 = 196 个 token。
2. **[CLS] token**：在序列前加一个可学习的向量，最后一层它的输出作为整张图的表示，用于分类或对比学习。不少模型改用所有 patch 的平均池化（或注意力池化，如 SigLIP 的 MAP head）。VLM 一般不用 [CLS]，而是取**全部 patch token** 交给语言模型，因为问答需要空间细节。
3. **位置编码**：
   - **可学习的绝对位置编码**：每个位置一个向量，原始 ViT 和 CLIP 的做法。换分辨率时要把位置编码当作二维网格做插值，分辨率差得多时效果会下降。
   - **2D RoPE**：把每个 token 的行号和列号分别编码进一半的维度，天然支持任意大小的网格，不需要插值。Qwen2-VL 起的 ViT、EVA-02 等采用这种做法。

VLM 常取 ViT **倒数第二层**而不是最后一层的特征（LLaVA 的做法）：最后一层被对比学习目标塑造得偏向全局语义，倒数第二层保留更多局部细节。

## 对比学习预训练 {#contrastive}

{% include learn-fig.html src="multimodal/clip-siglip" cap="<b>CLIP 与 SigLIP 的损失。</b>CLIP 对图文相似度矩阵按行、按列各做一次 softmax，正例在对角线上；SigLIP 把每个格子当作独立的二分类。" %}

### CLIP

一个 batch 有 N 对图文，图像编码器和文本编码器各得到归一化向量，算出 N×N 的相似度矩阵。损失是**对称的 InfoNCE**：每张图在 N 段文本中找出自己的配对（行 softmax），每段文本在 N 张图中找出自己的配对（列 softmax），两个交叉熵取平均。温度是可学习参数。

```python
def clip_loss(img, txt, logit_scale):            # img, txt: [N, D]，已 L2 归一化
    logits = logit_scale * img @ txt.T            # [N, N]
    labels = torch.arange(len(img), device=img.device)
    return (F.cross_entropy(logits, labels) + F.cross_entropy(logits.T, labels)) / 2
```

CLIP 用 4 亿图文对训练，得到的特征和文本空间对齐，零样本分类很强，这也是它成为 VLM 视觉编码器起点的原因。

### SigLIP

SigLIP 把损失改成对每个图文对独立的二分类：配对的标签为 1，其余为 0，用 `σ(t·s + b)` 计算概率（t 为温度，b 为可学习偏置，初始化成较大的负数，因为负例远多于正例）。

好处：

- **不需要全局归一化**。softmax 需要整行、整列的分母，分布式训练时要收集全部相似度；sigmoid 每个格子独立计算，可以分块计算、减少通信，batch 可以做得很大，小 batch 时效果也更好。
- 同等算力下效果更好，SigLIP 及其后续 **SigLIP 2**（2025，加入 caption 解码、自蒸馏和掩码预测，并提供支持原生宽高比的 NaFlex 版本）成为当前开源 VLM 最常用的视觉编码器。

### EVA-CLIP

EVA-CLIP 先用掩码图像建模（重建 CLIP 特征）预训练 ViT，再用改进的训练技巧（LAMB 优化器、随机丢弃 token、FlashAttention）做 CLIP 训练，用更少的数据达到更好的效果，并训练出数十亿参数的 ViT。InternVL 的 InternViT 也走类似的“先训大视觉模型、再与语言对齐”的路线。

## 自监督与细粒度特征 {#ssl}

对比学习只要求“整张图和一句话匹配”，因此对计数、位置、小物体、文字等细节不敏感。自监督方法不依赖文本，能学到更多空间信息：

- **MAE**：随机遮住 75% 的 patch，编码器只处理可见的 25%，轻量解码器重建被遮住的像素。训练高效，特征经过微调后很好，但直接冻结使用（linear probe）时语义性较弱。
- **DINOv2**：自蒸馏（学生网络匹配教师网络对不同裁剪的输出，教师是学生的指数滑动平均），结合 patch 级的掩码预测（iBOT），并在精选的 1.4 亿张图上训练。它的 **patch 特征**在分割、深度估计、对应点匹配上很强。2025 年的 **DINOv3** 把规模扩大到 70 亿参数，用 Gram anchoring 解决长训练中稠密特征退化的问题。

**在 VLM 中的应用**：

- 把 SigLIP（语义对齐）和 DINOv2（空间细节）的特征拼接或混合，在需要定位和细粒度感知的任务上更好（Cambrian、Eagle 等工作的结论；OpenVLA 也用这一组合）。
- 高分辨率输入比换编码器更直接：文字和小物体首先需要足够多的像素。下一节和“分辨率与视觉 token”一篇专门讲这个问题。

## 原生分辨率 ViT 与窗口注意力 {#native}

传统做法把所有图像缩放到固定的正方形（如 336×336），文档、长图会严重变形，小字直接糊掉。**原生分辨率 ViT** 按图像原本的宽高比和尺寸切块：

- **NaViT**（patch n' pack）：不同尺寸图像的 patch 打包进同一序列，用注意力 mask 隔开。
- **Qwen2-VL / Qwen2.5-VL** 的 ViT：用 2D RoPE，图像尺寸只要是 28 的倍数即可，输出 token 数随分辨率变化，并设置最小和最大像素数控制成本。

问题是 token 数随像素数线性增长，全局注意力的计算量按平方增长。**窗口注意力**让大部分层只在局部窗口内计算注意力，只保留少数几层全局注意力传递全图信息（Qwen2.5-VL 的 ViT 即如此），计算量接近线性。另一条路线是切图（AnyRes），把大图切成固定大小的子图分别编码，代价是子图之间缺少交互。

2025 年后的趋势是视觉特征不只取一层：Qwen3-VL 的 DeepStack 把 ViT 多个层级的特征分别注入 LLM 的不同层，兼顾低层细节和高层语义。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
ViT 用 P×P 卷积把图切成 patch token，加位置编码（可学习的要插值，2D RoPE 天然支持任意网格）；VLM 取全部 patch token，常用倒数第二层。CLIP 用对称 InfoNCE（行列各一次 softmax）；SigLIP 每个图文对独立 sigmoid，不需要全局归一化，通信少、小 batch 也好，SigLIP 2 是当前主流。对比学习特征偏全局语义，MAE / DINOv2 自监督特征保留更多空间细节，VLM 常把 SigLIP 与 DINOv2 结合。原生分辨率 ViT（NaViT、Qwen2-VL）按原宽高比切块，用窗口注意力 + 少数全局层控制计算量；新趋势是多层视觉特征注入（DeepStack）。
</div>
