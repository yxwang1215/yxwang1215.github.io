---
title: 训练稳定性
dir: pretrain
order: 4
node: 训练稳定性
topics: [stability]
cover: /images/learn/pretrain/loss-spike.svg
lead: 大模型训练最怕的不是慢，而是跑了三周突然 loss 飙升、再也回不去。这一篇讲不稳定有哪些表现、通常由什么引起、有哪些预防手段，以及出事之后怎么处理、平时该盯哪些曲线。
goals:
  - 认出 loss spike、发散、logits 增长、熵坍缩这几种不稳定的现象。
  - 把常见原因（学习率、精度、坏数据、Adam 设置、logits 漂移）和对应手段一一对上。
  - 讲清 z-loss、QK-Norm 的原理，以及回滚 + 跳数据的处置流程。
  - 知道该监控哪些指标，以及它们为什么能提前预警。
sections:
  - {t: "现象：loss spike、发散、梯度范数暴涨、attention logits 增长、熵坍缩", id: symptoms}
  - {t: "原因：学习率过高、数值精度、坏数据、Adam ε/β2 设置、输出层 logits 漂移", id: causes}
  - {t: "手段", id: remedies}
  - {t: "监控：loss、grad norm、update/param 比、各层激活统计、attention 熵", id: monitor}
---

## 现象 {#symptoms}

- **loss spike**：loss 在几十步内突然跳高，有时几百步后自己恢复，有时恢复不到原来的水平。PaLM、OPT、BLOOM 的训练日志里都记录了大量尖峰。
- **发散**：loss 跳上去就回不来，甚至变成 NaN。
- **梯度范数暴涨**：全局梯度范数比平时高一到几个数量级，常常是尖峰的前兆或同时出现。
- **attention logits 增长**：某些层 `q·k` 的最大值随训练持续变大，可能到几百上千。
- **熵坍缩**：logits 变大的直接后果是注意力分布变得极尖（熵趋近 0），每个 query 只盯一个 key，梯度几乎为零；输出层也可能出现类似的 logits 漂移。

{% include learn-fig.html src="pretrain/loss-spike" cap="<b>尖峰与回滚。</b>从尖峰前的 checkpoint 重启并跳过附近的数据，通常就能绕过去。" %}

## 原因 {#causes}

不稳定往往是几个因素叠加，常见的有：

1. **学习率过高**：最常见的原因。模型越大，最优学习率越小，可容忍的上限也越低。
2. **数值精度**：FP16 的动态范围只有 ±65504，激活或梯度一大就溢出；BF16 范围够大但只有 7 位尾数，在 softmax、Norm、大量累加时会累积误差。
3. **坏数据**：一批异常数据（大段重复字符、乱码、超长 URL）会产生异常大的梯度。PaLM 发现重启后跳过这批数据，尖峰就不再出现，说明“特定数据 + 特定参数状态”的组合是诱因。
4. **Adam 的 ε 和 β2**：Wortsman et al. (2023) 的分析：某些参数的梯度长期很小，`v` 随之变得很小；一旦这些参数突然收到一个正常大小的梯度，`m/√v` 就会非常大，造成一次巨大的更新。β2 过大（0.999）会让 `v` 跟不上变化，加剧这个问题；ε 的大小决定了这种放大的上限。
5. **输出层 logits 漂移**：输出 logits 的整体尺度（softmax 归一化项 `log Z`）可以自由漂移而不影响 loss，但漂到很大时数值就不稳定了。

## 手段 {#remedies}

### 梯度裁剪、warmup、降学习率

- **梯度裁剪**：全局梯度范数超过阈值（通常 1.0）就整体缩放到阈值。它限制了单步更新的大小，是最基本的保险。
- **warmup**：前期用小学习率，等 Adam 的二阶矩估计稳定下来。
- **降学习率**：尖峰频繁出现时，最直接的做法就是降低峰值学习率，代价是收敛变慢。

### QK-Norm、z-loss、logit soft-capping

这三个都针对“logits 失控增长”：

- **QK-Norm**：在点积前对 q、k 做 RMSNorm，把注意力 logits 的大小限制住（ViT-22B、OLMo 2、Qwen3）。
- **z-loss**：PaLM 在损失里加一项 `10⁻⁴ · (log Z)²`，其中 `Z = Σ exp(z_i)` 是输出 softmax 的归一化项。它不改变预测分布，只鼓励 `log Z` 接近 0，阻止输出 logits 整体漂移。MoE 的 router 也常用 z-loss。
- **logit soft-capping**：`z ← c·tanh(z/c)`，平滑地把 logits 限制在 ±c 内（Gemma 2）。

### 去 bias、embedding 缩放 / LayerNorm

- **去掉 bias**：PaLM 报告去掉所有 bias 后大模型训练更稳定。
- **embedding 缩放或 embedding 后加 LayerNorm**：embedding 层的梯度稀疏且尺度特殊。BLOOM 在 embedding 之后加 LayerNorm 以稳定训练；Gemma 把 embedding 乘 `√d`；还有做法是缩小 embedding 层的梯度（GLM-130B 的 embedding gradient shrink）。

### BF16 + 关键算子 FP32

现在的标准是 BF16 混合精度：矩阵乘用 BF16（快），但以下部分保留 FP32：

- 主权重和优化器状态；
- softmax、LayerNorm/RMSNorm 的内部计算；
- 损失计算和梯度的跨卡归约（all-reduce 的累加）。

BF16 与 FP16 位数相同，但指数位多（8 位，与 FP32 相同），基本不会溢出，因此不再需要 FP16 时代的 loss scaling。

### 回滚 checkpoint + 跳过数据批次

尖峰发生后的标准处置：

1. 从尖峰前约 100–200 步的 checkpoint 恢复；
2. 跳过尖峰附近的 200–500 个 batch；
3. 必要时临时降低学习率。

这要求数据加载器是**确定性的**，并且能按步数精确定位。PaLM 报告这种处理几乎总能让训练继续下去。OPT-175B 的训练日志里记录了几十次这样的人工干预。

### 2026：QK-Clip 与 mHC

- **QK-Clip**：QK-Norm 要在推理时对每个头的 K 做归一化，但 MLA 推理时把 K 吸收进低秩潜变量，不会完整地生成每个头的 K，因此用不了 QK-Norm。QK-Clip 改为在**权重上**做约束：每步更新后，若某个头的最大 logit 超过阈值，就按比例缩小这个头的 `W_q`、`W_k`。它不改变推理时的计算，Kimi K2 依靠它在 1T 参数规模上实现了无 spike 训练。
- **mHC（流形约束的超连接）**：Hyper-Connections 把一条残差流扩展成多条，并用可学习的矩阵在各条流之间混合，表达能力更强，但混合矩阵破坏了残差的恒等映射，深层时信号会放大或衰减，训练不稳定。DeepSeek 的 mHC 把混合矩阵约束为**双随机矩阵**（每行、每列之和都为 1，用 Sinkhorn 迭代投影），保证多层叠加后信号的总量不变，恢复了恒等映射的稳定性，并已用于 DeepSeek-V4。

## 监控 {#monitor}

{% include learn-fig.html src="pretrain/stability-monitor" cap="<b>要同时盯的几条曲线。</b>grad norm 和最大注意力 logit 往往比 loss 更早出现异常。" %}

- **loss**：既看总 loss，也看分领域的验证 loss。只看总 loss 可能掩盖某个领域的退化。
- **grad norm**：全局和分层的梯度范数。范数持续上升或频繁触发裁剪是危险信号。
- **update / param 比**：每步参数更新量的范数除以参数自身的范数，健康值通常在 `1e-3` 量级。某一层这个比值突然变大，说明它的有效学习率过高。
- **各层激活统计**：每层输出的均值、方差、最大值。激活最大值持续增长是 logits 失控的前兆。
- **attention 熵**：每层每个头注意力分布的熵。熵骤降意味着熵坍缩即将发生。

监控不只是画图，还要设置自动报警：指标超阈值时通知值班的人，或者自动触发回滚。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
排查思路：先看 grad norm 和各层 logits 是谁先异常 → 对应原因（学习率、坏数据、Adam ε/β2、logits 漂移）。预防：梯度裁剪、warmup、β2=0.95、QK-Norm、z-loss、去 bias、BF16 + 关键算子 FP32。处置：回滚到尖峰前 checkpoint、跳过数据、必要时降学习率。
</div>
