---
title: 混合精度与低精度训练
dir: infra
order: 5
node: 混合精度与低精度训练
topics: [ep-precision]
cover: /images/learn/infra/fp-formats.svg
lead: 用更少的 bit 表示数字，计算翻倍、显存和通信减半，但数值范围和精度也随之缩小。这一篇从浮点格式讲起，讲 AMP 和 loss scaling、优化器状态的精度、FP8 训练的缩放与累加，以及低精度通信。
goals:
  - 说出各浮点格式的指数位与尾数位，解释 BF16 为什么不需要 loss scaling。
  - 讲清 autocast 和 GradScaler 的工作方式，以及为什么要保留 FP32 主权重。
  - 解释 FP8 训练中的延迟缩放、细粒度块缩放、高精度累加，以及哪些算子要保留高精度。
sections:
  - {t: "FP32 / TF32 / FP16 / BF16 / FP8（E4M3、E5M2）位宽与范围", id: formats}
  - {t: "AMP：autocast、GradScaler（FP16 动态 loss scaling）", id: amp}
  - {t: "主权重 FP32、优化器状态精度、8-bit 优化器", id: master}
  - {t: "FP8 训练：缩放方式（per-tensor 延迟缩放、细粒度 block 缩放）、高精度累加、敏感算子保留高精度", id: fp8}
  - {t: "低精度通信：梯度/参数量化传输", id: comm}
---

## 浮点格式 {#formats}

{% include learn-fig.html src="infra/fp-formats" cap="<b>浮点格式的位分配。</b>指数位决定能表示的范围，尾数位决定相对精度。" %}

一个浮点数 = 符号 × 2^指数 × (1 + 尾数)。指数位越多，范围越大；尾数位越多，精度越高。

| 格式 | 符号/指数/尾数 | 最大值 | 相对精度（约） | 用途 |
|:---|:---|:---|:---|:---|
| FP32 | 1/8/23 | 3.4e38 | 1e-7 | 主权重、优化器状态、归约累加 |
| TF32 | 1/8/10 | 同 FP32 | 1e-3 | Ampere 起 Tensor Core 内部用于 FP32 矩阵乘（输入输出仍是 FP32） |
| BF16 | 1/8/7 | 3.4e38 | 8e-3 | 大模型训练的主流计算精度 |
| FP16 | 1/5/10 | 65504 | 1e-3 | 精度比 BF16 高，但范围小，需要 loss scaling |
| FP8 E4M3 | 1/4/3 | 448 | 6e-2 | 前向的权重和激活 |
| FP8 E5M2 | 1/5/2 | 57344 | 1.2e-1 | 反向的梯度（需要更大范围） |

**BF16 vs FP16**：BF16 与 FP32 有相同的 8 位指数，范围一样，几乎不会上溢或下溢，所以不需要 loss scaling，可以直接替换 FP32 做计算；代价是尾数只有 7 位，精度比 FP16 低。大模型训练中梯度和激活的范围变化很大，**范围比精度更重要**，所以 BF16 成为主流。

## AMP {#amp}

自动混合精度（Automatic Mixed Precision）的思路：适合低精度的运算（矩阵乘、卷积）用 FP16/BF16，数值敏感的运算（求和、softmax、LayerNorm、损失）用 FP32。

### autocast

```python
with torch.autocast(device_type="cuda", dtype=torch.bfloat16):
    loss = model(x)          # 前向在 autocast 区域内
loss.backward()              # 反向不需要放在 autocast 里
```

autocast 维护一张算子列表：`matmul`、`linear`、`conv` 等转成低精度计算；`softmax`、`log_softmax`、`layer_norm`、`sum`、损失函数等保持（或提升到）FP32；其余算子按输入中最宽的类型执行。参数本身仍然是 FP32，autocast 在调用算子时做临时的类型转换（并缓存转换结果）。

### GradScaler（FP16 动态 loss scaling）

FP16 能表示的最小正规数约为 `6e-5`（非正规数到 `6e-8`）。很多梯度比这还小，在 FP16 中会**下溢成 0**，模型就学不动了。

**loss scaling**：反向前把损失乘以一个大数 S（如 2¹⁶），根据链式法则所有梯度也被放大 S 倍，脱离下溢区；更新参数前再把梯度除以 S。

**动态调整**：

- 每一步检查梯度中是否有 inf/NaN（说明 S 太大导致上溢）。如果有，**跳过这一步的更新**，S 减半；
- 连续 N 步（如 2000 步）没有溢出，S 加倍，尽量使用更大的范围。

```python
scaler = torch.cuda.amp.GradScaler()
with torch.autocast("cuda", dtype=torch.float16):
    loss = model(x)
scaler.scale(loss).backward()
scaler.unscale_(optimizer)                 # 梯度裁剪前先还原
torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
scaler.step(optimizer)                     # 有 inf/NaN 时跳过
scaler.update()
```

BF16 的范围与 FP32 相同，**不需要 GradScaler**。

## 主权重、优化器状态精度、8-bit 优化器 {#master}

### 主权重 FP32

参数更新 `Δw = −lr × update` 往往比 w 本身小好几个数量级。BF16 只有 8 位有效二进制位（约 2–3 位十进制有效数字），w = 1.0 时，比 `2⁻⁸ ≈ 0.004` 小的增量加上去会被舍入掉。大量的小更新全部丢失，训练停滞。

所以优化器维护一份 **FP32 的主权重**，更新在 FP32 上进行，再转换成 BF16 用于下一步的前向和反向。这就是模型状态中“FP32 主权重 4 字节”的来源。

### 优化器状态精度

Adam 的一阶矩 m 和二阶矩 v 通常也用 FP32 存储。v 是梯度平方的滑动平均，数值范围可能非常小或非常大，低精度下容易下溢或损失精度。

一些优化方向：

- **BF16 的 m、v**：可以，但需要小心，尤其是 v；
- **随机舍入（stochastic rounding）**或 **Kahan 求和**：在只有 BF16 主权重的情况下，通过补偿舍入误差来保持更新，节省 FP32 主权重的显存。

### 8-bit 优化器

bitsandbytes 的 8-bit Adam：

- m、v 以 8 bit 存储，使用**分块量化**（每 2048 个元素一个缩放系数），避免离群值影响整体精度；
- 使用**动态量化**（非线性的量化映射，在 0 附近更密），适应 m、v 的分布；
- 更新时把一块反量化到 FP32，计算后再量化回去。

优化器状态从 8 字节降到 2 字节每参数，效果与 32-bit Adam 基本一致。embedding 层通常仍保留 32 位（更稳定）。

### 2026：Muon 的分布式实现

Muon 用 Newton–Schulz 迭代对动量做正交化，需要**完整的二维矩阵**；而 ZeRO / FSDP 把参数和梯度按行或扁平切分到不同 rank 上，每个 rank 只有一部分。Moonshot 的做法是在 DP 组内先 gather 出完整的梯度（动量）矩阵，计算正交化后只保留本 rank 需要的切片；额外的通信和计算相对于前向反向是可控的。也可以把不同矩阵分配给不同的 rank 各自完整计算，再广播结果，以减少重复计算。

## FP8 训练 {#fp8}

FP8 的 Tensor Core 算力是 BF16 的 2 倍。难点是 FP8 的范围极小（E4M3 最大 448），必须配合缩放才能使用：`x_fp8 = cast(x / s)`，计算后再乘回 s。

{% include learn-fig.html src="infra/fp8-scaling" cap="<b>FP8 的缩放粒度。</b>per-tensor 缩放时一个离群值会拉大整个张量的 scale；块缩放把影响限制在一个块里。" %}

### per-tensor 延迟缩放

NVIDIA Transformer Engine 最初的方案：每个张量一个缩放系数。为了避免每一步都先扫描一遍张量求最大值（多一次读显存），使用**延迟缩放**：保留过去若干步（如 1024 步）的 amax 历史，用历史最大值计算当前步的 scale。

问题：激活中的离群值（某些通道的值比其他通道大上百倍）会拉大整个张量的 scale，使正常值的精度严重下降；而且 amax 突变时延迟缩放会导致上溢。

### 细粒度 block 缩放

DeepSeek-V3 是第一个公开报告用 FP8 训练超大规模模型（671B）的工作，它的做法：

- **激活**：按 `1 × 128` 的 tile（每个 token 的每 128 个通道）设一个 scale；
- **权重**：按 `128 × 128` 的 block 设一个 scale；
- scale **在线计算**（当前的 amax），不使用延迟缩放；
- 离群值只影响所在的 tile 或 block，其他部分的精度不受影响。

NVIDIA Blackwell 引入了硬件支持的 **MXFP8**（每 32 个元素共享一个 2 的幂次 scale），把细粒度缩放的开销放进 Tensor Core。

### 高精度累加

FP8 GEMM 在 Tensor Core 内部的累加精度有限。DeepSeek 发现 H800 上 FP8 GEMM 的累加只保留约 14 位精度，当 K 维很大（如 4096）时，累加误差可达 2% 左右。

做法：Tensor Core 每累加 `N_C = 128` 个元素（4 次 WGMMA）后，把部分和**提升到 CUDA Core 的 FP32 寄存器**中累加，并在这时乘上细粒度的 scale。这样既保持了 Tensor Core 的吞吐，又保证了累加精度。

### 敏感算子保留高精度

不是所有地方都用 FP8：

- **用 FP8**：线性层的 GEMM（前向、对输入的反向梯度、对权重的反向梯度三个 GEMM），这是计算的大头；
- **保留 BF16/FP32**：embedding、输出层（lm_head）、MoE 的门控（路由）、归一化层、注意力的 softmax；主权重、梯度累加、优化器状态保持 FP32；
- DeepSeek-V3 还把某些激活（如注意力后线性层的输入）保存为更高精度的格式，把要缓存的激活和要通信的数据（MoE dispatch）用 FP8 存储和传输。

结果：DeepSeek-V3 的 FP8 训练相对于 BF16 的损失误差保持在 0.25% 以内。

### 2026：微缩放格式与 4-bit 预训练

- **微缩放（microscaling）**：按小块共享缩放因子，比整个张量一个缩放能更好地适应局部数值范围。**MXFP8 / MXFP4**（OCP 标准）每 32 个元素共享一个 E8M0 缩放（只能是 2 的幂，缩放本身最多带来约 2 倍的误差）；**NVFP4** 每 16 个元素共享一个 E4M3 缩放，外加一个张量级 FP32 缩放，块更小、缩放更精细，精度明显好于 MXFP4。FP4 元素本身是 E2M1，只能表示 ±0、0.5、1、1.5、2、3、4、6。
- **4-bit 预训练**：NVIDIA 用 NVFP4 训练 12B 模型 10T token，loss 和下游指标接近 FP8 基线。关键技巧：
  - **随机 Hadamard 变换**：激活和梯度中少数离群值会把整块的缩放拉大，使其余元素被量化成 0。先乘一个正交的随机 Hadamard 矩阵，把离群值的能量分散到各个维度，块内分布更均匀；因为正交，矩阵乘的结果在数学上不变。
  - **二维块量化**：权重按 16×16 的块缩放，前向和反向（转置后）看到一致的量化结果。
  - **随机舍入**：梯度用随机舍入，期望无偏，避免确定性舍入在多步中累积出系统偏差。
  - **保留少量高精度层**：前后若干层和敏感部分保持 BF16。

## 低精度通信 {#comm}

通信量和数据的字节数成正比，降低通信精度可以直接减少通信时间：

- **梯度压缩**：all-reduce 时用 BF16 而不是 FP32 传输梯度（很常见）；进一步可以用 FP8 或 INT8，但 reduce 时的求和需要较高精度，否则多张卡的误差会累积。所以常见的做法是低精度传输 + 高精度累加，或者用 reduce-scatter 实现，在接收端用 FP32 求和；
- **参数量化传输**：ZeRO-3/FSDP 的 all-gather 参数用 INT8 或 FP8 传输（ZeRO++ 的 qwZ），参数是只读的，量化误差不会累积；
- **MoE dispatch**：DeepSeek-V3 在 all-to-all dispatch 之前把激活量化成 FP8，通信量减半；combine 用 BF16 保证精度；
- **1-bit Adam / 1-bit LAMB**：先用全精度训练一段时间，待 Adam 的方差稳定后冻结它，之后只用 1 bit 压缩通信动量（带误差补偿），通信量降低到原来的 1/16 左右。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
BF16 是 1/8/7，范围同 FP32、无需 loss scaling；FP16 是 1/5/10，最大 65504，需要 GradScaler 动态 loss scaling（溢出跳过并减半，稳定后加倍）。autocast 让矩阵乘用低精度、softmax/norm/损失用 FP32。主权重必须 FP32，否则小更新被舍入掉；8-bit Adam 分块量化 m、v。FP8：E4M3 前向、E5M2 梯度；DeepSeek-V3 用 1×128 激活、128×128 权重的细粒度缩放 + 每 128 次累加提升到 FP32，embedding、lm_head、门控、norm 保留高精度。通信可用 BF16/FP8 传输、高精度累加。
</div>
