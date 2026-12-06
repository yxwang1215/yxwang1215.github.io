---
title: 生成与统一模型
dir: multimodal
order: 8
node: 生成与统一模型
topics: [genvla]
cover: /images/learn/multimodal/diffusion-flow.svg
lead: 图像和视频生成的主流是扩散模型，近两年基本转向 Transformer 主干加 flow matching 目标。另一条主线是把理解和生成放进同一个模型：要么都离散成 token 做自回归，要么让自回归负责文本、扩散负责图像。这一篇讲清这些方法的训练目标和取舍。
goals:
  - 写出 DDPM 的前向加噪与训练目标，说清 DiT 的结构特点。
  - 说清 flow matching（rectified flow）与 DDPM 的区别，以及 classifier-free guidance。
  - 比较理解与生成统一的几条路线及其代表模型。
sections:
  - {t: "扩散模型基础（DDPM、DiT、flow matching）", id: diffusion}
  - {t: "理解与生成统一（离散 token 自回归、自回归 + 扩散混合）", id: unified}
---

## 扩散模型基础 {#diffusion}

{% include learn-fig.html src="multimodal/diffusion-flow" cap="<b>DDPM 与 flow matching。</b>DDPM 预测加入的噪声，采样路径弯曲；flow matching 在数据和噪声之间走直线，预测速度，采样步数更少。" %}

### DDPM

**前向过程**：逐步向数据加高斯噪声，任意时刻可以一步写出：`x_t = √ᾱ_t · x₀ + √(1−ᾱ_t) · ε`，其中 `ε ~ N(0, I)`，`ᾱ_t` 随 t 从 1 递减到接近 0。

**训练目标**：网络根据带噪的 `x_t` 和时间步 t 预测加入的噪声，用均方误差：

```python
def ddpm_loss(model, x0, alphas_bar):
    t = torch.randint(0, len(alphas_bar), (x0.size(0),))
    eps = torch.randn_like(x0)
    a = alphas_bar[t].view(-1, *[1] * (x0.dim() - 1))
    xt = a.sqrt() * x0 + (1 - a).sqrt() * eps
    return F.mse_loss(model(xt, t), eps)
```

**采样**：从纯噪声开始，反复用预测的噪声去噪。原始 DDPM 需要上千步，DDIM 等确定性采样器可以降到几十步。

**隐空间扩散**：直接在像素上做扩散成本太高，Stable Diffusion 等先用 VAE 把图像压缩到低维隐空间（如 8 倍下采样），在隐空间做扩散，最后解码回像素。

### DiT

DiT 用 Transformer 替代 U-Net 作为去噪网络：把隐空间特征切成 patch 作为 token（与 ViT 相同），时间步和类别等条件通过 **adaLN-Zero** 注入，即用条件向量回归出每层 LayerNorm 的缩放和偏移，以及残差分支的门控系数（初始化为 0，使每个块初始时为恒等映射）。DiT 展现出和 LLM 类似的扩展性：模型越大、计算越多，生成质量越好。SD3、FLUX、Sora 类视频模型都采用 Transformer 主干，文本条件常通过与图像 token 拼接后做联合注意力（MM-DiT）注入。

### Flow matching

**Rectified flow / flow matching** 在数据 x₀ 和噪声 ε 之间用直线插值：`x_t = (1−t)·x₀ + t·ε`，网络预测沿这条直线的**速度** `v = ε − x₀`：

```python
def flow_loss(model, x0):
    t = torch.rand(x0.size(0)).view(-1, *[1] * (x0.dim() - 1))
    eps = torch.randn_like(x0)
    xt = (1 - t) * x0 + t * eps
    return F.mse_loss(model(xt, t.flatten()), eps - x0)
```

采样时从 t = 1 的噪声出发，解常微分方程 `dx/dt = v`，沿 −v 方向走回 t = 0。与 DDPM 的区别：

- 路径更直，采样所需步数更少（几步到几十步），也更容易蒸馏成少步模型。
- 目标形式更简单，训练更稳定。SD3、FLUX 以及 π0 的动作头都使用 flow matching。
- 两者本质相通：预测噪声、预测 x₀、预测速度可以相互换算，区别在于噪声调度和加权方式。

### Classifier-free guidance

训练时以一定概率丢掉条件（如文本），让同一个模型同时学会有条件和无条件预测。采样时：`ε = ε_uncond + w · (ε_cond − ε_uncond)`，w > 1 时生成结果更贴合条件，但多样性下降、w 过大会过饱和。代价是每步需要两次前向。

## 理解与生成统一 {#unified}

目标是一个模型既能看图回答问题，又能按指令生成和编辑图像，两种能力相互促进。主要路线：

| 路线 | 做法 | 代表 | 优点 | 问题 |
|---|---|---|---|---|
| 离散 token 自回归 | VQ tokenizer 把图像变成离散 token，与文本统一做下一个 token 预测 | Chameleon、Emu3 | 架构和目标完全统一，可以直接复用 LLM 基础设施 | 离散化损失细节，理解能力偏弱；生成需要数千个 token，速度慢 |
| 解耦视觉编码 | 理解用语义编码器（SigLIP），生成用 VQ tokenizer，共享一个自回归 Transformer | Janus、Janus-Pro | 缓解理解与生成对视觉表示需求的冲突 | 生成仍受离散 token 限制 |
| 自回归 + 扩散混合 | 一个 Transformer 对文本用语言模型损失，对图像 patch 用扩散损失（连续表示） | Transfusion、BAGEL | 图像用连续表示，生成质量高 | 两种目标的平衡、训练复杂 |
| LLM + 外接扩散解码器 | LLM 输出条件向量或查询，交给扩散模型生成图像 | 多数“理解 + 生成”系统 | 可以利用现成的强扩散模型 | 不是真正端到端统一，LLM 对像素细节控制有限 |
| 掩码 / 离散扩散 | 用掩码预测并行生成图像 token | Show-o 等 | 比逐 token 自回归快 | 质量与扩展性仍在发展 |

**关键矛盾**：理解需要高层语义特征（对比学习编码器擅长），生成需要能重建像素的细节特征（VAE / VQ 擅长），一个表示很难同时兼顾。这是解耦编码和混合方案出现的原因，也是 2025 年后统一 tokenizer（同时具备语义和重建能力）的研究热点。

2025 年 GPT-4o 的原生图像生成显示了统一模型在指令遵循、文字渲染、多轮编辑上的优势，开源社区随后在统一模型方向投入明显增加。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
DDPM：`x_t = √ᾱ·x₀ + √(1−ᾱ)·ε`，网络预测 ε，MSE 损失，DDIM 等减少采样步数；隐空间扩散先用 VAE 压缩。DiT 用 Transformer 去噪，adaLN-Zero 注入条件，扩展性好。flow matching：`x_t = (1−t)x₀ + tε`，预测速度 `ε − x₀`，路径直、步数少，SD3、FLUX、π0 采用。CFG：`ε_u + w(ε_c − ε_u)`，每步两次前向。统一模型：离散 token 自回归（Chameleon、Emu3）统一但损失细节；解耦编码（Janus）缓解理解与生成的表示冲突；AR + 扩散混合（Transfusion、BAGEL）图像保持连续表示；核心矛盾是语义特征与重建特征难以兼得。
</div>
