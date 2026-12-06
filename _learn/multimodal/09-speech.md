---
title: 语音与音频
dir: multimodal
order: 9
node: 语音与音频
topics: [vlm]
lead: 语音大模型有两种输入表示：Whisper 类编码器输出的连续特征适合理解，音频 codec 的离散 token 既能理解也能生成。端到端语音对话在此基础上还要解决流式输出和延迟问题。这一篇讲清两类音频表示，以及从级联系统到全双工对话模型的演进。
goals:
  - 说清 Whisper 编码器的输入输出，以及它如何接入 LLM。
  - 解释音频 codec 的残差向量量化，以及语义 token 与声学 token 的区别。
  - 比较级联与端到端语音对话，说清流式生成、全双工和延迟的关键设计。
sections:
  - {t: "音频编码（Whisper encoder、音频 codec token）", id: encode}
  - {t: "端到端语音对话、流式与延迟", id: dialog}
---

## 音频编码 {#encode}

### Whisper encoder

Whisper 是在 68 万小时（v3 更多）弱监督数据上训练的编码器-解码器语音识别模型，它的编码器被广泛用作语音理解的“音频 ViT”：

- **输入**：16 kHz 音频切成 30 秒窗口，计算 log-Mel 频谱（80 维，v3 为 128 维），每 10 ms 一帧，30 秒共 3000 帧。
- **编码**：两层卷积（第二层步长为 2）下采样到每 20 ms 一帧，即 **50 Hz**，30 秒对应 1500 个特征向量，再经 Transformer 编码。
- **接入 LLM**：与 VLM 相同，用投影层把音频特征映射到 LLM 维度。50 Hz 对 LLM 来说太密，通常再做池化或拼接下采样（如 Qwen2-Audio 池化到约 25 Hz，也有模型降到 12.5 Hz 甚至更低）。

Whisper 特征擅长语音内容（识别、翻译、理解），但对音色、情感、环境声的保留有限；它是连续特征，不能直接用于生成语音。

### 音频 codec token

神经音频 codec（SoundStream、EnCodec、DAC 等）是一个自编码器：编码器把波形压缩成低帧率的特征，用**残差向量量化（RVQ）**离散化，解码器从离散码重建波形。

- **RVQ**：第一个码本量化特征，第二个码本量化第一层的残差，依此类推。前几层码本表示主要内容，后面的层补充细节。每帧有多个码本的 token（如 8 个），码本越多音质越好。
- **帧率与 token 数**：例如 Moshi 使用的 Mimi codec 为 12.5 Hz、每帧 8 个码本，即每秒 100 个 token。帧率越低，LLM 处理越省，但重建难度越大。
- **语义 token 与声学 token**：codec 的 token 偏向声学（音色、韵律），语言模型从中学习语义较难；自监督语音模型（HuBERT 等）的聚类 token 偏向语义。较新的 codec 把语义蒸馏进第一层码本（Mimi 用 WavLM 蒸馏第一层），兼顾两者，或分别使用语义 tokenizer 和声学 tokenizer。

LLM 生成多码本 token 的方式：逐码本展开（序列变长）、按延迟模式错开（MusicGen）、或用一个小 Transformer 在每个时间步内生成各码本（Moshi 的 Depth Transformer）。

## 端到端语音对话 {#dialog}

### 从级联到端到端

- **级联**：ASR → LLM → TTS。模块化、易调试、文本能力强。缺点是延迟累加（等识别完、等 LLM 生成完一句再合成），丢失语气、情感等副语言信息，难以处理打断和插话。
- **端到端**：模型直接接收语音并输出语音（或语音 token）。可以保留副语言信息，延迟更低，支持更自然的交互。

### 典型结构

- **Thinker-Talker**（Qwen2.5-Omni、Qwen3-Omni）：Thinker 是多模态 LLM，负责理解输入并生成文本；Talker 以 Thinker 的隐状态和文本为条件，流式生成语音 token，再由 codec 解码器生成波形。文本能力由 Thinker 保证，语音生成与之并行。
- **文本与语音交错 / 并行**：模型同时输出文本 token 和语音 token，文本作为“内心独白”引导语音内容（Moshi 的 inner monologue），先生成文本再生成对应语音能显著提升语音回答的内容质量。
- **全双工**：Moshi 同时建模用户和模型两路音频流，模型在每个时间步都在“听”和“说”，可以随时被打断、可以插话附和。半双工系统则需要语音活动检测（VAD）判断用户何时说完。

### 流式与延迟

延迟是语音交互体验的核心指标，常看**首包延迟**（用户说完到听到第一段声音）：

- 输入侧：流式编码，不必等整句说完；用 VAD 或模型自身判断话轮结束。
- 生成侧：LLM 生成少量 token 后就开始合成，codec 解码器需要支持流式（因果卷积、分块解码）。
- 模型侧：低帧率 token（12.5 Hz）减少每秒需要生成的 token；多码本用小模型并行生成。
- 参考量级：Moshi 报告理论延迟 160 ms、实际约 200 ms；人类对话中话轮切换的间隔约 200 ms 量级，几百毫秒以内体验较自然。

难点：端到端语音模型的“智商”通常低于同规模文本模型（语音模态上的推理和知识能力有损失），这也是 Thinker-Talker 与文本引导设计流行的原因。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
Whisper 编码器：16 kHz → 30 秒窗口 log-Mel（80 / 128 维，100 帧每秒）→ 卷积下采样到 50 Hz（1500 帧）→ Transformer；接 LLM 时再池化降帧率，适合理解不能生成。codec：自编码器 + RVQ 多码本，Mimi 12.5 Hz × 8 码本；codec token 偏声学、HuBERT 类偏语义，新 codec 把语义蒸馏进第一层码本。级联 ASR→LLM→TTS 延迟累加、丢副语言；端到端有 Thinker-Talker（Qwen-Omni）、文本内心独白引导语音（Moshi）、全双工双流建模。延迟靠流式编解码、低帧率 token、小模型生成多码本，Moshi 实际约 200 ms。
</div>
