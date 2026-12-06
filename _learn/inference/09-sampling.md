---
title: 采样与输出控制
dir: inference
order: 9
node: 采样与输出控制
topics: [specdec, engine]
cover: /images/learn/inference/constrained.svg
lead: 模型算出 logits 之后，怎么变成一个 token 也是推理系统的一部分：采样参数决定输出的多样性与质量，约束解码保证输出能被程序解析，停止条件和流式输出决定用户看到什么。这一篇从工程实现的角度讲这些环节。
goals:
  - 说清 temperature、top-k、top-p、min-p 和三种惩罚的公式与执行顺序。
  - 解释 beam search 适合和不适合的场景。
  - 讲清约束解码怎么把 JSON schema 变成 token mask，以及 XGrammar 为什么快。
sections:
  - {t: "temperature、top-k、top-p、min-p、重复/频率/存在惩罚", id: params}
  - {t: "beam search 的适用与退化", id: beam}
  - {t: "结构化输出：约束解码（语法/JSON schema → token mask，XGrammar、Outlines）", id: constrained}
  - {t: "停止条件、流式输出（SSE）", id: stop}
---

## 采样参数 {#params}

{% include learn-fig.html src="foundations/temperature" cap="<b>温度对分布的影响。</b>温度越低越尖锐，越高越平坦。" %}

| 参数 | 做法 | 作用 |
|:---|:---|:---|
| temperature T | `softmax(z / T)` | T < 1 更确定，T > 1 更多样；T → 0 等价于贪心 |
| top-k | 只保留概率最高的 k 个 token，重新归一化 | 截掉长尾；k 固定，不随分布形状自适应 |
| top-p（nucleus） | 按概率从高到低累加，保留累计概率刚达到 p 的最小集合 | 分布尖时只留几个，分布平时留很多，自适应 |
| min-p | 只保留概率 ≥ `min_p × p_max` 的 token | 阈值随最大概率缩放；高温度下比 top-p 更稳 |
| 重复惩罚（repetition） | 出现过的 token：logit > 0 时除以 θ，< 0 时乘以 θ（θ > 1） | 抑制重复；对 prompt 中的 token 也生效 |
| 频率惩罚（frequency） | `z −= α × 该 token 已出现的次数` | 出现越多罚越重 |
| 存在惩罚（presence） | `z −= β`（只要出现过） | 鼓励换新话题 |

**执行顺序**（vLLM 等引擎的典型顺序）：惩罚项作用在原始 logits 上 → 除以温度 → top-k / top-p / min-p 截断 → softmax → 采样。顺序不同结果会不同，比如先截断再调温度和先调温度再截断，保留的集合不一样。

**工程实现**：

- 每个请求的采样参数不同，但要在一个 batch 内一起做。参数作为张量传入，向量化计算；
- top-p 需要排序，词表十几万时排序本身不便宜。FlashInfer 等用基于拒绝采样的无排序 top-k/top-p kernel；
- 惩罚需要每个请求已生成 token 的计数，引擎在 GPU 上维护一个计数张量；
- 推理模型的推荐参数通常是 temperature 0.6、top-p 0.95；贪心解码容易陷入无限重复。

采样方法本身的原理见[架构基础 · 训练目标与解码]({{ '/interview/learn/foundations/07-objectives-decoding/' | relative_url }})。

## beam search {#beam}

beam search 每一步保留得分最高的 B 条部分序列（得分是对数概率之和），扩展后再选出 B 条，最后输出得分最高的完整序列。为了不偏向短序列，通常用长度归一化：`score = log P(y) / |y|^α`。

**适用**：答案相对确定、追求“最可能的输出”的任务：机器翻译、语音识别、摘要、短文本生成。在这些任务上它比贪心更好。

**退化**：在开放式生成中，beam search 的输出往往**枯燥、重复**。原因是人类写的文本并不是概率最高的文本（Holtzman et al. 2019 “The Curious Case of Neural Text Degeneration”），最大化概率会偏向通用、安全、重复的表达。此外：

- 计算和 KV 开销是 B 倍（虽然可以共享 prompt 的 KV）；
- 和 continuous batching 配合复杂，不同 beam 之间要频繁复制和丢弃 KV（写时复制）；
- 对话模型和推理模型几乎都用采样而不是 beam search。vLLM 的 V1 版本已经弱化了 beam search 的支持。

## 结构化输出 {#constrained}

{% include learn-fig.html src="inference/constrained" cap="<b>约束解码。</b>语法状态决定当前允许哪些 token，不允许的 token 的 logit 设为负无穷。" %}

很多应用需要模型输出合法的 JSON、符合某个 schema、或者匹配正则表达式。只靠 prompt 要求，模型偶尔会输出不合法的格式。**约束解码**在采样前把不合法的 token 屏蔽掉，从机制上保证合法。

### 做法

1. 把约束（JSON schema、正则、EBNF 语法）编译成一个自动机：正则对应有限状态机（FSM），JSON schema 和更一般的语法对应下推自动机（PDA，带栈，能处理嵌套括号）；
2. 每一步根据当前状态，计算词表中哪些 token 可以被接受（token 可能是多个字符，要检查整个字符串能否被自动机接受）；
3. 生成一个 token mask（位图），把不允许的 logit 设为 `−∞`，再正常采样；
4. 用采样到的 token 推进自动机状态。

### 难点：速度

词表有十几万个 token，每一步都要检查每个 token 是否合法，朴素实现会让 CPU 成为瓶颈，拖慢 decode。

- **Outlines**：对正则/FSM，预先计算“每个状态 → 允许的 token 集合”的索引，运行时直接查表。对于有栈的语法，状态数会爆炸，预计算不可行；
- **XGrammar**（被 vLLM、SGLang、TensorRT-LLM 采用）：
  - 把 token 分成**上下文无关**的（只看当前位置就能判断合法与否，大多数 token 属于这类）和**上下文相关**的（需要看栈）。前者的结果预先计算并缓存，运行时只检查少数后者；
  - 持久化栈结构，快速回滚和分支；
  - mask 的计算在 CPU 上进行，与 GPU 的前向计算**重叠**执行，几乎没有额外延迟。

### 注意事项

- 约束解码保证格式合法，但可能影响内容质量：模型“想”输出的 token 被屏蔽后，只能选一个合法但概率较低的；
- 如果模型在训练中见过类似的格式，约束的副作用就小；
- 推理模型可以先自由思考，只在最终答案部分开启约束；
- 函数调用（tool call）的参数生成也常用约束解码。

## 停止条件与流式输出 {#stop}

### 停止条件

- **EOS token**：模型生成了结束符（如 `<|im_end|>`、`<|eot_id|>`）。注意有些模型有多个结束符，都要配置；
- **最大长度**：`max_tokens` 或上下文窗口上限。返回结果里要标明 `finish_reason = "length"`，让调用方知道输出被截断了；
- **停止字符串**：用户指定的字符串（如 `"\nUser:"`）。它可能跨越多个 token，需要在 detokenize 后的文本上检测，并且在流式输出时**延迟输出可能是停止串前缀的部分**，确认不是停止串后再发出，否则用户会看到停止串的一部分。

### 流式输出（SSE）

OpenAI 兼容的 API 用 Server-Sent Events 流式返回：HTTP 响应保持打开，服务端每生成一段内容就发送一个 `data: {...}` 事件，最后发送 `data: [DONE]`。

实现细节：

- **增量 detokenize**：不能单独解码每个 token。BPE 的 token 可能是半个汉字（UTF-8 的部分字节），也可能前后 token 的解码结果依赖空格合并规则。做法是维护一个偏移量，每次解码最近的几个 token，只输出新增的、完整的字符；
- **背压与断连**：客户端断开连接时要及时取消请求、释放 KV，否则浪费 GPU；
- 多个并行采样（n > 1）或工具调用时，事件中要带上序号和类型；
- 首包要尽快发出，因为它决定了用户感知的 TTFT。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
采样顺序：惩罚 → 温度 → top-k/top-p/min-p 截断 → softmax → 采样。top-p 按累计概率自适应，min-p 按最大概率比例截断；重复惩罚按比例、频率惩罚按次数、存在惩罚按是否出现。beam search 适合翻译等确定性任务，开放生成会枯燥重复。约束解码把 schema 编译成 FSM/PDA，每步生成 token mask；XGrammar 区分上下文无关/相关 token、预计算并与 GPU 重叠。停止串要在文本层检测并延迟输出；SSE 流式需要增量 detokenize 和断连取消。
</div>
