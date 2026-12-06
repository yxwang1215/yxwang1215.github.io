---
title: 硬件与性能基础
dir: infra
order: 1
node: 硬件与性能基础
topics: [kernel, comm]
cover: /images/learn/infra/gpu-arch.svg
lead: 所有并行策略和 kernel 优化，最后都要落到“这块卡有多少算力、多少带宽、卡之间怎么连”上。这一篇把 GPU 的结构、存储层次、关键数字、互联与网络拓扑讲清楚，并用 roofline 把它们串起来，后面各篇的估算都以这里的数字为准。
goals:
  - 说出 SM、warp、Tensor Core、共享内存的含义，以及它们和 kernel 性能的关系。
  - 记住 A100、H100 的算力与带宽，能用 roofline 判断一个算子是计算密集还是访存密集。
  - 区分 NVLink、InfiniBand、PCIe 的带宽量级，解释 rail-optimized 网络和 GPU-NIC 亲和。
sections:
  - {t: "GPU 结构：SM、Tensor Core、CUDA Core、warp（32 线程）、寄存器", id: gpu}
  - {t: "存储层次：寄存器 → 共享内存/L1（SRAM）→ L2 → HBM；带宽与容量差异", id: memory}
  - {t: "关键参数：A100（312 TFLOPS BF16、2.0 TB/s）、H100 SXM（989 TFLOPS BF16 稠密、3.35 TB/s）", id: specs}
  - {t: "互联：NVLink/NVSwitch（机内，数百 GB/s 量级）、InfiniBand/RoCE（机间）、PCIe", id: interconnect}
  - {t: "Roofline 模型：算术强度、计算密集 vs 访存密集", id: roofline}
  - {t: "拓扑：rail-optimized 网络、胖树、NUMA 与 GPU-NIC 亲和", id: topology}
---

## GPU 结构 {#gpu}

{% include learn-fig.html src="infra/gpu-arch" cap="<b>GPU 的层级。</b>一块 GPU 由上百个 SM 组成；每个 SM 里有 Tensor Core、CUDA Core、寄存器和共享内存。" %}

- **SM（Streaming Multiprocessor）**：GPU 的基本计算单元。A100 有 108 个，H100 SXM 有 132 个。一个线程块（block）只能在一个 SM 上运行，SM 之间不能直接共享寄存器和共享内存；
- **CUDA Core**：做标量的 FP32/INT32 运算。逐元素运算（激活函数、Norm 的一部分）用它；
- **Tensor Core**：专门做小矩阵乘加（如 `16×8×16` 的 `D = A·B + C`），BF16/FP16/FP8 的算力几乎全来自它。矩阵乘能否用上 Tensor Core、形状是否对齐（维度是 8 或 16 的倍数），直接决定能拿到多少算力；
- **warp**：32 个线程组成一个 warp，是 SM 调度的基本单位。一个 warp 内的线程同时执行同一条指令（SIMT）。如果 warp 内的线程走了不同的分支（warp divergence），两条分支要串行执行；
- **寄存器**：每个线程私有，最快的存储。每个 SM 有 64K 个 32 位寄存器（256 KB）。一个线程用的寄存器越多，SM 上能同时驻留的 warp 就越少（occupancy 越低），隐藏访存延迟的能力越弱。

## 存储层次 {#memory}

{% include learn-fig.html src="infra/mem-hierarchy" cap="<b>GPU 的存储层次。</b>越靠近计算单元越快、越小。kernel 优化的核心就是让数据尽量待在上层，少去 HBM。" %}

| 层级 | 容量（H100） | 特点 |
|:---|:---|:---|
| 寄存器 | 每 SM 256 KB | 线程私有，零延迟 |
| 共享内存 / L1（SRAM） | 每 SM 最多 228 KB | 同一线程块内共享，程序员显式管理；FlashAttention、GEMM 分块都靠它 |
| L2 缓存 | 50 MB | 全卡共享，硬件管理 |
| HBM | 80 GB | 带宽 3.35 TB/s；所有张量默认放这里 |

关键是**带宽差距**：HBM 的带宽已经远远跟不上算力。H100 每秒能做约 1000 T 次 BF16 运算，却只能从 HBM 读 3.35 TB。一个只做逐元素运算的算子（如 GeLU，每读 2 字节算几次），速度完全由 HBM 带宽决定，Tensor Core 几乎闲着。这就是为什么要做**算子融合**和**分块**：一次把数据读进 SRAM，在上面做尽量多的运算再写回。

## 关键参数 {#specs}

| 卡 | BF16 稠密算力 | FP8 稠密算力 | HBM 容量 | HBM 带宽 | NVLink 带宽（双向） |
|:---|---:|---:|---:|---:|---:|
| A100 SXM | 312 TFLOPS | — | 40/80 GB | 1.6/2.0 TB/s | 600 GB/s |
| H100 SXM | 989 TFLOPS | 1979 TFLOPS | 80 GB | 3.35 TB/s | 900 GB/s |
| H800 SXM | 989 TFLOPS | 1979 TFLOPS | 80 GB | 3.35 TB/s | 400 GB/s |
| H200 | 989 TFLOPS | 1979 TFLOPS | 141 GB | 4.8 TB/s | 900 GB/s |
| B200 | ~2250 TFLOPS | ~4500 TFLOPS | 192 GB | 8 TB/s | 1.8 TB/s |

几个要注意的点：

- 厂商宣传的数字常常是**稀疏**算力（2:4 结构化稀疏），是稠密的两倍，算 MFU 时要用稠密值；
- H800 是 H100 的出口版本，算力相同，NVLink 带宽被限制到 400 GB/s，这正是 DeepSeek-V3 要精心设计通信重叠（DualPipe）的原因之一；
- 实际能达到的矩阵乘算力约为峰值的 70%–80%，带宽约为峰值的 80%–90%。

### 2026：Blackwell 与机柜级 NVLink

- **FP4 Tensor Core**：Blackwell（B200、GB200）新增 FP4（NVFP4 / MXFP4）的 Tensor Core，吞吐约为 FP8 的两倍，使 4-bit 推理和 4-bit 预训练成为现实选项（见“混合精度”一篇）。
- **GB200 NVL72**：把 72 张 GPU 放进一个 NVLink 域，全互联。原来只能在 8 卡机内做的 TP 和 EP 可以扩展到整个机柜，MoE 的 all-to-all 大部分走 NVLink 而不是 IB，流水线级数也可以减少。新的约束是：机柜之间仍是 IB，数据并行和跨柜通信要按柜做拓扑感知；故障域也变大了，一张卡出问题可能影响整个机柜。

## 互联 {#interconnect}

| 互联 | 位置 | 带宽量级（单向） | 说明 |
|:---|:---|:---|:---|
| NVLink + NVSwitch | 机内 GPU 之间 | H100：450 GB/s 每卡 | 8 卡全互联；NVL72 等机柜方案把 NVLink 域扩展到 72 卡 |
| InfiniBand / RoCE | 机间 | 每卡 400 Gb/s ≈ 50 GB/s | GPUDirect RDMA 绕过 CPU；IB 延迟更低、RoCE 基于以太网更便宜 |
| PCIe 5.0 ×16 | GPU ↔ CPU、网卡 | 约 64 GB/s | 卸载（offload）、数据加载都走它 |

数量级差距决定了并行策略的排布：**机内 NVLink 比机间网络快近 10 倍**。所以通信最频繁、数据量最大的 TP 放在机内；PP、DP 这些通信较少或容易重叠的放在机间（见[模型并行]({{ '/interview/learn/infra/04-model-parallel/' | relative_url }}#combo)）。

## Roofline 模型 {#roofline}

{% include learn-fig.html src="inference/roofline" cap="<b>Roofline。</b>横轴是算术强度，拐点由“算力 / 带宽”决定。" %}

**算术强度** = 运算量（FLOP）/ 访存量（Byte）。一个 kernel 能达到的性能：

$$\text{可达算力} = \min\big(\text{峰值算力},\ \text{算术强度} \times \text{带宽}\big)$$

拐点在 `峰值算力 / 带宽`：A100 约 156，H100 约 295 FLOP/Byte。

**几个算子的算术强度**（BF16）：

- 逐元素加法：读 2 个数写 1 个数（6 字节），做 1 次运算，强度约 0.17，极度访存密集；
- LayerNorm / RMSNorm、softmax、GeLU：强度 1 左右，访存密集；
- 矩阵乘 `[M,K] × [K,N]`：运算 `2MKN`，访存 `2(MK + KN + MN)`。方阵 `M = K = N = 4096` 时强度约 1365，计算密集；但当 M = 1（decode）时强度约 1，访存密集。

训练中的矩阵乘基本都是计算密集的；而大量的逐元素和归约算子是访存密集的，单个耗时不多，但加起来可能占到 20%–30% 的时间，这就是融合 kernel 的价值。

## 拓扑 {#topology}

{% include learn-fig.html src="infra/topology" cap="<b>rail-optimized 网络。</b>每台机器第 i 号 GPU 的网卡都接到第 i 个 leaf 交换机上。" %}

- **胖树（fat-tree）**：交换机分 leaf、spine（甚至 core）多层，上行带宽与下行带宽相等（无收敛），任意两台机器之间的带宽都能跑满。大规模训练集群的标准拓扑；
- **rail-optimized**：8 卡机每张卡配一张网卡，所有机器的第 i 号网卡接到同一组 leaf 交换机（第 i 条“轨道”）。集合通信中，跨机通信通常发生在**同号卡**之间（TP 组在机内，DP 组由各机器的同号卡组成），这样同号卡之间只经过一个 leaf，延迟低、不争用 spine；需要跨轨道时，先在机内通过 NVLink 转到对应号的卡（PXN）；
- **NUMA 与 GPU-NIC 亲和**：一台服务器通常有两个 CPU 插槽，每个插槽下挂一半的 GPU 和网卡（通过 PCIe 交换芯片）。GPU 应该使用**同一个 PCIe 交换芯片下**的网卡，数据加载进程绑定在对应 NUMA 节点的 CPU 和内存上。否则数据要绕道 CPU 间的互联，带宽下降、延迟上升。NCCL 会读取拓扑自动选择，但容器环境下拓扑信息不全时需要手动设置（如 `NCCL_IB_HCA`）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
SM 是计算单元，warp 是 32 线程的调度单位，Tensor Core 提供矩阵乘算力；寄存器 → SRAM → L2 → HBM 越来越大越来越慢。A100：312 TFLOPS / 2.0 TB/s；H100：989 TFLOPS / 3.35 TB/s，拐点约 295 FLOP/Byte。机内 NVLink（数百 GB/s）比机间 IB（每卡约 50 GB/s）快近 10 倍，所以 TP 放机内。逐元素算子访存密集，大矩阵乘计算密集。集群用胖树 + rail-optimized，注意 GPU 与网卡、CPU 的 NUMA 亲和。
</div>
