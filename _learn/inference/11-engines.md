---
title: 推理引擎与生态
dir: inference
order: 11
node: 推理引擎与生态
topics: [engine]
cover: /images/learn/inference/radix.svg
lead: 面试中常被问“vLLM 和 SGLang 有什么区别”“V1 架构改了什么”“端侧推理和服务端推理的瓶颈有什么不同”。这一篇按引擎梳理核心设计，最后讲端侧推理。
goals:
  - 说出 vLLM 的核心组件和 V1 架构的主要改动。
  - 解释 SGLang 的 RadixAttention、结构化生成和零开销调度。
  - 对比 TensorRT-LLM、LMDeploy、llama.cpp 的定位，说出端侧推理的约束。
sections:
  - {t: "vLLM：PagedAttention、调度器、V1 架构", id: vllm}
  - {t: "SGLang：RadixAttention、结构化生成、零开销调度", id: sglang}
  - {t: "TensorRT-LLM、LMDeploy、llama.cpp（端侧、GGUF 量化）", id: others}
  - {t: "端侧推理：内存带宽限制、量化、NPU", id: edge}
---

## vLLM {#vllm}

vLLM 起源于 PagedAttention 论文（SOSP 2023），现在是使用最广的开源推理引擎。

### 核心组件

- **PagedAttention 与块管理器**：KV 分块存储，块表寻址，支持写时复制和前缀缓存（哈希块，APC）；
- **调度器**：continuous batching，每一步决定哪些请求运行、哪些等待、哪些被抢占；支持 chunked prefill、优先级调度；
- **模型执行器**：把模型切到多卡（TP/PP/EP），调用注意力后端（FlashAttention、FlashInfer 等），使用 CUDA Graph；
- **OpenAI 兼容的 API 服务**：`vllm serve` 一行命令启动。

另外还有投机解码、多 LoRA、量化（AWQ、GPTQ、FP8 等）、结构化输出（XGrammar）、多模态输入等功能。

### V1 架构

{% include learn-fig.html src="inference/vllm-v1" cap="<b>vLLM V1 的进程结构。</b>API 进程和 EngineCore 进程通过 ZeroMQ 通信，GPU 主循环不再被 Python 杂活拖慢。" %}

vLLM 在 2025 年把默认引擎切换到 V1，主要改动：

- **统一的调度抽象**：不再区分 prefill 和 decode 两个阶段，每个请求只是“已计算的 token 数”和“需要计算的 token 数”。调度器每一步给每个请求分配一定数量的 token，chunked prefill、前缀缓存命中、投机解码都自然地统一在这个框架下；
- **进程分离**：API 服务、tokenize/detokenize 和引擎核心（调度 + 执行）放在不同的进程，通过 ZeroMQ 通信，CPU 端的工作和 GPU 执行重叠，减少 Python 开销对 GPU 的拖累；
- **持久化 batch**：在 GPU 上缓存输入张量，每一步只更新变化的部分，而不是每步重新构造；
- **前缀缓存默认开启**，并且在命中率为 0 时开销也很小；
- **分段 CUDA Graph** 与 `torch.compile` 集成；注意力之外的部分用 CUDA Graph，注意力单独执行，兼顾灵活性和性能。

## SGLang {#sglang}

SGLang 最初是一个“前端语言 + 运行时”的系统（结构化生成语言），现在主要以高性能推理运行时被广泛使用，是 DeepSeek 等大规模 MoE 部署的主力引擎之一。

### RadixAttention

{% include learn-fig.html src="inference/radix" cap="<b>RadixAttention。</b>所有请求的 KV 组织成一棵基数树，新请求沿树匹配最长前缀。" %}

- 请求结束后不释放 KV，而是保留在一棵基数树里；树的每条边是一段 token 序列，节点上记录对应的 KV 块；
- 新请求沿树做最长前缀匹配，命中的部分直接复用，只计算剩下的部分；
- 显存不足时按 LRU 淘汰叶子节点；正在被请求引用的节点不能淘汰（引用计数）；
- **缓存感知调度**：优先调度前缀命中长的请求（近似于在树上做深度优先），提高命中率，避免共享的前缀在被使用之前就被淘汰。

相比 vLLM 的哈希块，基数树天然支持任意长度的前缀匹配和分支结构（多轮对话、并行采样、树搜索），对 few-shot、Agent、多轮对话等场景特别有效。

### 结构化生成

- **前端语言**：用 Python 描述包含多次生成、分支、选择的 LLM 程序（`gen`、`select`、`fork`），运行时自动利用前缀共享和并行；
- **压缩有限状态机**：约束解码时，如果状态机在某段路径上只有唯一的选择（比如 JSON 里固定的键名 `"name": `），就一次性把这段确定的 token 全部填入，跳过逐 token 解码，加快结构化输出的生成；
- 后端集成 XGrammar 做 token mask。

### 零开销调度

在常规实现中，每一步的流程是：CPU 调度 → GPU 执行 → CPU 处理结果（采样后的 token、检查停止条件）→ 下一步调度。CPU 工作期间 GPU 空闲。

SGLang 的“零开销”批调度器把 CPU 的调度与 GPU 的执行**重叠**：GPU 执行第 t 步时，CPU 已经在准备第 t+1 步的 batch（利用 future 机制处理第 t 步结果尚未出来的依赖）。这样 GPU 几乎没有空闲，小模型、小 batch 时提升明显。

此外 SGLang 在 DP attention、大规模 EP（配合 DeepEP、EPLB）、PD 分离等方面支持完善。

## TensorRT-LLM、LMDeploy、llama.cpp {#others}

| 引擎 | 来源 | 特点 |
|:---|:---|:---|
| TensorRT-LLM | NVIDIA | 基于 TensorRT 的深度优化，kernel 性能和 FP8/FP4 量化支持最早最好；in-flight batching、分页 KV、投机解码齐全。早期需要先编译模型引擎（构建时间长、灵活性差），新版本提供了 PyTorch 工作流；常与 Triton Inference Server、Dynamo 一起部署 |
| LMDeploy | 上海 AI Lab（InternLM） | TurboMind 引擎（C++/CUDA）性能高；W4A16（AWQ）、KV INT8/INT4 量化做得好；对国产模型和多模态模型支持好 |
| llama.cpp | 社区（ggml） | 纯 C/C++，几乎无依赖，可以在 CPU、Apple Silicon（Metal）、各种 GPU 上运行；**GGUF** 格式把模型权重、tokenizer、元数据打包成一个文件；提供 Q2_K 到 Q8_0 等多种量化格式（k-quants 按超块分组，每组带缩放系数，不同层可以混用不同精度）；Ollama、LM Studio 等桌面工具都基于它 |

**怎么选**：大规模在线服务首选 vLLM 或 SGLang（生态和新模型支持最快）；追求 NVIDIA 硬件上的极致性能选 TensorRT-LLM；个人电脑和边缘设备选 llama.cpp 系。

## 端侧推理 {#edge}

在手机、笔记本、车机上运行模型，约束和服务端完全不同：

### 内存带宽限制

端侧几乎总是 batch = 1，decode 是纯粹的访存受限。速度上限 = 内存带宽 / 模型字节数：

| 设备 | 内存带宽（约） | 4-bit 7B 模型（≈4 GB）的上限 |
|:---|:---|:---|
| 旗舰手机（LPDDR5X） | 60–80 GB/s | 15–20 token/s |
| M3/M4 Pro 笔记本 | 150–270 GB/s | 35–65 token/s |
| M2/M3 Ultra | 800 GB/s | 约 200 token/s |
| RTX 4090 | 1 TB/s | 约 250 token/s |

所以端侧首先要把模型做小、量化到低 bit。另外，内存容量也是硬约束：手机上的应用能用的内存通常只有几 GB，还要和系统、其他应用共享。

### 量化

- 权重 4 bit 是端侧的标配，常见 W4A16 或 W4A8；
- GGUF 的 k-quants、MLC-LLM、ExecuTorch、Apple 的 Core ML 都提供各自的量化方案；
- 敏感的层（embedding、lm_head、第一层）保留更高精度；
- 也可以用 QAT 训练出专为端侧的量化模型（Llama 3.2 1B/3B 的 QAT 版本、Gemma 3n、Apple Foundation Model 的 2-bit QAT）。

### NPU

手机 SoC 上的 NPU（高通 Hexagon、Apple Neural Engine、联发科 APU）INT8/INT4 算力很强、能效高，适合 prefill 这类计算密集的部分。但：

- NPU 对算子和形状的支持有限，动态形状（变长序列、KV 增长）不友好，往往需要固定长度或分段编译；
- decode 的瓶颈是带宽而不是算力，NPU 优势不明显；
- 常见的分工是 NPU 做 prefill、GPU 或 CPU 做 decode。

端侧的其他技巧：投机解码（用更小的模型做草稿）、在内存不足时从闪存按需加载权重（Apple 的 LLM in a flash）、与云端模型协同（简单的请求在端侧处理，复杂的请求交给云端）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
vLLM：PagedAttention + continuous batching + 哈希块前缀缓存；V1 统一了调度（每个请求只是“还要算多少 token”）、把 API/tokenize 和引擎核心拆到不同进程、默认开启前缀缓存和分段 CUDA Graph。SGLang：RadixAttention 基数树前缀缓存 + 缓存感知调度、压缩 FSM 加速结构化输出、CPU 调度与 GPU 执行重叠的零开销调度，大规模 EP 部署成熟。TensorRT-LLM 追求 NVIDIA 上的极致性能，llama.cpp/GGUF 面向端侧。端侧 batch=1，受内存带宽和容量限制，靠 4-bit 量化，NPU 适合做 prefill。
</div>
