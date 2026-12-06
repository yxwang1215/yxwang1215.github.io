---
title: 训练框架生态
dir: infra
order: 10
node: 训练框架生态
topics: [rl-sys, dp]
cover: /images/learn/infra/framework-stack.svg
lead: 面试官常问“你用过哪些训练框架，它们有什么区别，为什么选这个”。这一篇按层次梳理 Megatron、DeepSpeed、PyTorch 原生（FSDP2、DTensor、TorchTitan）以及其他框架，最后讲 RL 框架里的训练后端怎么选。
goals:
  - 说出 Megatron-Core、DeepSpeed、FSDP2/TorchTitan 各自的强项和典型使用场景。
  - 解释 DTensor 的抽象，以及它为什么让多维并行更容易组合。
  - 说明 verl 中 FSDP 后端与 Megatron 后端的取舍。
sections:
  - {t: "Megatron-LM / Megatron-Core：TP/PP/CP/EP、FP8", id: megatron}
  - {t: "DeepSpeed：ZeRO、Offload、Pipeline", id: deepspeed}
  - {t: "PyTorch 原生：FSDP2、DTensor、TorchTitan", id: native}
  - {t: "其他：nanotron、ColossalAI、veScale、MindSpeed（昇腾）", id: others}
  - {t: "RL 框架中的训练后端（verl 的 FSDP/Megatron 后端）", id: rl}
---

{% include learn-fig.html src="infra/framework-stack" cap="<b>训练框架的分层。</b>底层是 PyTorch 和通信库，中间是并行与显存引擎，上层是面向预训练、微调和 RL 的框架。" %}

## Megatron-LM / Megatron-Core {#megatron}

NVIDIA 的大模型训练框架。Megatron-LM 是完整的训练代码库，Megatron-Core 是从中抽出来的可复用库（并行层、调度、优化器、checkpoint），被 NeMo、verl 等上层框架调用。

**强项**：

- **并行最完整**：TP（含 SP）、PP（1F1B、交错调度）、CP（Ring Attention，含因果负载均衡）、EP（含 token dispatcher 的多种实现、DeepEP 集成）、DP（分布式优化器，相当于 ZeRO-1），可以任意组合；
- **FP8**：通过 Transformer Engine 支持 FP8 训练（延迟缩放、块缩放、MXFP8）；
- **性能**：大量融合 kernel、TP 通信与 GEMM 重叠、CUDA Graph，大规模稠密和 MoE 训练的 MFU 处于业界前列；
- **分布式 checkpoint**：与并行配置无关的格式，支持重新分片。

**不足**：模型结构需要按 Megatron 的方式实现（不能直接用 Hugging Face 的模型代码），学习和修改成本高；与 HF 格式之间需要转换权重。

适合：千卡以上的预训练、超大 MoE 训练。

## DeepSpeed {#deepspeed}

微软的分布式训练库，以 ZeRO 闻名。

- **ZeRO 1/2/3**：通过一个 JSON 配置就能启用，对模型代码几乎没有侵入，HF Trainer 和 Accelerate 原生集成；
- **Offload**：ZeRO-Offload 和 ZeRO-Infinity 把优化器状态、参数卸载到 CPU 或 NVMe，在显存有限的情况下训练大模型；
- **Pipeline**：提供流水线并行引擎（需要把模型改写成层的序列）；
- 其他：ZeRO++、1-bit Adam、DeepSpeed-Ulysses（序列并行）、DeepSpeed-MoE、DeepSpeed-Chat（RLHF）。

**定位**：易用性好，中等规模（几十到几百卡）的微调和训练非常常用；超大规模预训练中逐渐被 Megatron 和 PyTorch 原生方案取代（TP 支持较弱）。

## PyTorch 原生 {#native}

### DTensor

DTensor（分布式张量）是 PyTorch 原生的并行抽象：一个张量 + 一个**设备网格（DeviceMesh）** + 每个网格维度上的**放置方式（placement）**：

- `Shard(dim)`：沿某个维度切分；
- `Replicate()`：每个设备一份完整副本；
- `Partial()`：每个设备持有部分和，需要归约才能得到完整值。

例如一个二维网格 `(dp=8, tp=8)` 上的线性层权重可以是 `[Shard(0), Shard(1)]`：在 DP 维按行切（FSDP），在 TP 维按列切（TP）。DTensor 上的运算会根据输入的放置方式自动推导输出的放置方式，并在需要时插入通信（如 `Partial → Replicate` 时插入 all-reduce）。

这样，FSDP、TP、SP、CP 都可以表达为 DTensor 的不同放置方式，**多维并行的组合变得简单**，checkpoint 也可以统一处理。

### FSDP2

基于 DTensor 的 FSDP（`fully_shard`），按参数切分，详见[数据并行]({{ '/interview/learn/infra/03-data-parallel/' | relative_url }}#fsdp)。

### TorchTitan

PyTorch 官方的大模型预训练参考实现，展示了如何用原生组件做多维并行：

- FSDP2 + TP（`parallelize_module`）+ PP（`torch.distributed.pipelining`）+ CP；
- Float8 训练（`torchao`）、torch.compile、激活重算、分布式 checkpoint（DCP，含异步保存）；
- 代码量小、可读性好，对 HF 风格的模型代码改动不大。

PyTorch 原生方案的优势是与生态的一致性（模型代码不用改写成特殊格式）、维护有保障；性能在快速追赶 Megatron。

## 其他框架 {#others}

| 框架 | 来源 | 特点 |
|:---|:---|:---|
| nanotron | Hugging Face | 轻量的 3D 并行预训练框架，代码简洁；SmolLM 系列用它训练；配套的 Ultra-Scale Playbook 是很好的学习材料 |
| ColossalAI | 潞晨科技 | 较早提供多种并行（含 2D/2.5D/3D 张量并行）、异构内存管理（Gemini）；易用性导向 |
| veScale | 字节 | 基于 PyTorch 原生 DTensor 的大模型训练框架，强调“单设备语义”（写单卡代码，自动并行）与自动并行规划 |
| MindSpeed | 华为 | 面向昇腾 NPU 的 Megatron 适配与加速库，使 Megatron 系的训练代码可以在昇腾上运行；配套 MindSpeed-LLM、MindSpeed-RL |

此外，微调领域常用 LLaMA-Factory、ms-swift、Axolotl、Unsloth 等，它们大多基于 HF Transformers + DeepSpeed/FSDP，侧重易用的配置和丰富的微调方法。

## RL 框架中的训练后端 {#rl}

RL 框架（verl、OpenRLHF、NeMo-RL 等）需要同时运行推理引擎（生成）和训练引擎（更新）。训练引擎通常复用上面的框架：

**verl 的两种训练后端**：

| | FSDP / FSDP2 后端 | Megatron 后端 |
|:---|:---|:---|
| 模型支持 | 直接使用 HF 模型，新模型几乎开箱即用 | 需要 Megatron 格式的模型实现和权重转换 |
| 并行 | 主要是数据并行切分 + Ulysses 序列并行 | TP/PP/CP/EP 完整，适合超大模型和 MoE |
| 规模 | 中小规模（≤ 几十 B 稠密）首选 | 大规模、MoE（如 DeepSeek-V3、Qwen3-235B） |
| 易用性 | 配置简单，便于研究和快速实验 | 配置复杂，性能和扩展性更好 |

选择时还要考虑**权重同步**：训练引擎的切分方式（FSDP 分片或 Megatron 的 TP/PP 切片）要转换成推理引擎（vLLM/SGLang）的 TP 切分，Megatron 后端的转换更复杂。大规模 MoE 的 RL 训练一般选 Megatron 后端；研究原型和中小模型用 FSDP 后端。RL 系统的其他方面见[后训练 · RL 系统与工程]({{ '/interview/learn/posttrain/10-rl-system/' | relative_url }})。

### 2026：全异步 RL 与训推一致

- **全异步**：生成集群和训练集群分开，rollout 不等训练完成就继续用稍旧的权重生成（AReaL 等）。为保证正确性：限制样本的**陈旧度**（生成时的策略版本与当前版本之差不超过 η）；用**解耦的 PPO 目标**，把实际生成样本的“行为策略”与用于裁剪的“近端策略”分开，前者做重要性采样修正、后者做信任域裁剪；支持**可中断 rollout**，更新权重时中断正在生成的序列、用新权重继续，并记录每个 token 的生成版本或 logprob。
- **训推权重同步**：训练完成一步后，把新权重快速推送到推理引擎（NCCL 广播、按桶传输、权重热更新），同步耗时直接影响整体吞吐。
- **批不变 kernel**：推理引擎在不同 batch 大小下会选择不同的切分和归约顺序，结果在末位上不同，导致推理引擎的 logprob 与训练框架重算的不一致，on-policy 实际变成 off-policy。批不变的矩阵乘、RMSNorm、注意力 kernel 能让同一输入在任意 batch 下逐比特一致；另一种做法是用截断重要性采样修正两者的差异。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
Megatron-Core：TP/PP/CP/EP/FP8 最完整、性能最好，需要改写模型，适合千卡预训练和大 MoE。DeepSpeed：ZeRO + Offload，配置简单、侵入小，适合中等规模微调。PyTorch 原生：DTensor 用 Shard/Replicate/Partial 统一表达各种并行，FSDP2 按参数切分，TorchTitan 是多维并行的参考实现。其他：nanotron、ColossalAI、veScale、MindSpeed（昇腾）。verl 的 FSDP 后端易用、适合中小模型，Megatron 后端适合大模型和 MoE。
</div>
