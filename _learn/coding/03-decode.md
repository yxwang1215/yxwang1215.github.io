---
title: 手撕推理与解码
dir: coding
order: 3
node: 推理与解码
topics: [inference-code]
lead: 推理方向的手撕题考察你是否真正理解生成过程：KV cache 怎么在循环里传递、采样参数按什么顺序作用于 logits、beam search 为什么要做长度归一化、投机解码为什么是无损的，以及 BPE 是怎么一步步合并出来的。
goals:
  - 写出带 KV cache 的贪心解码循环，处理 EOS 与 batch 中提前结束的序列。
  - 按正确顺序实现重复惩罚、温度、top-k、top-p 采样。
  - 写出带长度归一化的 beam search。
  - 写出投机解码的接受-拒绝采样，并说明为什么输出分布与目标模型一致。
  - 写出简化版 BPE 的训练与编码。
sections:
  - {t: "贪心解码（带 KV cache）", id: greedy}
  - {t: "temperature、top-k、top-p、重复惩罚", id: sampling}
  - {t: "beam search（长度归一化）", id: beam}
  - {t: "投机解码的接受-拒绝采样", id: spec}
  - {t: "BPE 编码/训练（简化版）", id: bpe}
---

下面假设 `model(ids, cache=None, pos=0)` 返回 `(logits [B, t, V], new_cache)`，与“手撕模型组件”一篇里的带缓存注意力一致。

## 贪心解码 {#greedy}

```python
import torch, torch.nn.functional as F

@torch.no_grad()
def greedy(model, prompt, max_new, eos_id):
    # prompt: [B, T]（假设左 padding 已处理好或 B=1）
    logits, cache = model(prompt)                       # prefill：一次处理整个 prompt
    pos = prompt.size(1)
    out = prompt
    done = torch.zeros(prompt.size(0), dtype=torch.bool, device=prompt.device)
    for _ in range(max_new):
        nxt = logits[:, -1].argmax(-1)                  # 只看最后一个位置
        nxt = torch.where(done, torch.full_like(nxt, eos_id), nxt)   # 已结束的序列继续填 EOS
        out = torch.cat([out, nxt[:, None]], 1)
        done |= nxt == eos_id
        if done.all():
            break
        logits, cache = model(nxt[:, None], cache=cache, pos=pos)    # decode：每步只送 1 个新 token
        pos += 1
    return out
```

- prefill 后**只取最后一个位置**的 logits；decode 阶段每步只输入新 token，位置要递增。
- batch 中各序列结束时间不同，已结束的要继续填充并在最后截断；生产系统用 continuous batching 把结束的请求换出。
- 常见错误：decode 时把整个序列重新送进模型（等于没用缓存）；位置从 0 开始导致 RoPE 错误。

OJ：[带 KV Cache 的增量解码](/interview/oj/#kv-decode)

## 采样 {#sampling}

```python
def sample(logits, prev_ids, temperature=1.0, top_k=0, top_p=1.0, rep_penalty=1.0):
    # logits: [B, V]  prev_ids: [B, L] 已生成（或上下文中）的 token
    logits = logits.float().clone()
    if rep_penalty != 1.0:                              # CTRL 式重复惩罚：出现过的 token，正 logit 除、负 logit 乘
        score = logits.gather(1, prev_ids)
        score = torch.where(score > 0, score / rep_penalty, score * rep_penalty)
        logits.scatter_(1, prev_ids, score)
    if temperature == 0:
        return logits.argmax(-1)
    logits = logits / temperature
    if top_k > 0:
        kth = logits.topk(top_k, -1).values[:, -1:]
        logits = logits.masked_fill(logits < kth, float("-inf"))
    if top_p < 1.0:
        sorted_logits, idx = logits.sort(-1, descending=True)
        cum = sorted_logits.softmax(-1).cumsum(-1)
        remove = cum - sorted_logits.softmax(-1) > top_p      # 去掉“之前的累计概率已超过 p”的 token，保证至少留一个
        sorted_logits = sorted_logits.masked_fill(remove, float("-inf"))
        logits = torch.full_like(logits, float("-inf")).scatter(1, idx, sorted_logits)
    return torch.multinomial(logits.softmax(-1), 1).squeeze(-1)
```

- **顺序**：惩罚 → 温度 → top-k → top-p → 采样，这是 Hugging Face 的常见顺序；不同引擎的顺序可能略有不同，面试中说明你的约定即可。
- top-p 的边界：保留使累计概率**首次达到** p 的最小集合，必须保证至少保留概率最大的那个 token。
- 温度 → 0 退化为贪心；温度 > 1 让分布更平。
- 频率惩罚和存在惩罚（OpenAI 风格）是减法形式：`logit −= α·count + β·[count>0]`，与上面的乘法式重复惩罚不同。

OJ：[Top-k 与 Top-p 过滤](/interview/oj/#topp)

## beam search {#beam}

```python
@torch.no_grad()
def beam_search(model, prompt, beam=4, max_new=50, eos_id=2, alpha=0.6):
    # prompt: [1, T]（单条序列）；为清晰起见每步重算整个序列，不用缓存
    beams = [(prompt[0].tolist(), 0.0)]               # (token 序列, 累计 logprob)
    finished = []
    for _ in range(max_new):
        cand = []
        for seq, score in beams:
            logits, _ = model(torch.tensor([seq]))
            logp = F.log_softmax(logits[0, -1].float(), -1)
            top = logp.topk(beam)
            for lp, tok in zip(top.values.tolist(), top.indices.tolist()):
                cand.append((seq + [tok], score + lp))
        cand.sort(key=lambda x: x[1], reverse=True)
        beams = []
        for seq, score in cand:
            if seq[-1] == eos_id:
                gen_len = len(seq) - prompt.size(1)
                finished.append((seq, score / (gen_len ** alpha)))   # 长度归一化
            else:
                beams.append((seq, score))
            if len(beams) == beam:
                break
        if not beams or len(finished) >= beam:
            break
    finished += [(s, sc / ((len(s) - prompt.size(1)) ** alpha)) for s, sc in beams]
    return max(finished, key=lambda x: x[1])[0]
```

- **为什么要长度归一化**：logprob 累加起来只会越来越小，不归一化时 beam search 偏好短序列（过早输出 EOS）。除以 `len^α`（α 在 0.6–1 之间）抵消这种偏好。
- 每步从 `beam × V` 个候选里选 top-beam，结束的序列放入完成列表，不再扩展。
- 开放式生成很少用 beam search：它倾向于高概率但重复、乏味的文本；在翻译、语音识别等有明确目标的任务上效果好。

## 投机解码 {#spec}

```python
def speculative_accept(p_target, q_draft, draft_tokens):
    # p_target: [k+1, V] 目标模型在 k 个草稿位置及其后一个位置的概率
    # q_draft:  [k, V]   草稿模型在 k 个位置的概率；draft_tokens: [k]
    out = []
    for i, x in enumerate(draft_tokens.tolist()):
        p, q = p_target[i, x], q_draft[i, x]
        if torch.rand(()) < torch.clamp(p / q, max=1.0):      # 以 min(1, p/q) 的概率接受
            out.append(x)
        else:
            resid = torch.clamp(p_target[i] - q_draft[i], min=0) # 拒绝：从残差分布 norm(max(0, p − q)) 重采样
            out.append(torch.multinomial(resid / resid.sum(), 1).item())
            return out                                          # 第一个被拒绝后停止
    out.append(torch.multinomial(p_target[-1], 1).item())       # 全部接受：额外从目标模型采一个
    return out
```

- **无损性**：对任意 token x，最终被输出的概率是 `q(x)·min(1, p(x)/q(x)) + (拒绝概率)·残差(x) = min(q, p) + max(0, p − q) = p(x)`，与直接从目标模型采样完全一致。
- 一次目标模型前向就能验证 k 个草稿 token（并行算出 k+1 个位置的分布），这正是加速的来源；期望每轮产出 `(1 − α^(k+1)) / (1 − α)` 个 token（α 为平均接受率）。
- 贪心解码时退化为：草稿 token 等于目标模型的 argmax 就接受。
- 拒绝后要回滚 KV cache 到被接受的位置。

OJ：[投机解码的接受与重采样](/interview/oj/#spec-decode)

## BPE {#bpe}

```python
from collections import Counter

def bpe_train(words, num_merges):
    # words: {单词: 频次}；每个词先拆成字符序列，末尾加结束符以区分词尾
    vocab = {tuple(w) + ("</w>",): c for w, c in words.items()}
    merges = []
    for _ in range(num_merges):
        pairs = Counter()
        for sym, c in vocab.items():
            for a, b in zip(sym, sym[1:]):
                pairs[a, b] += c
        if not pairs:
            break
        best = max(pairs, key=pairs.get)                      # 频次最高的相邻对
        merges.append(best)
        new_vocab = {}
        for sym, c in vocab.items():
            out, i = [], 0
            while i < len(sym):
                if i + 1 < len(sym) and (sym[i], sym[i + 1]) == best:
                    out.append(sym[i] + sym[i + 1]); i += 2
                else:
                    out.append(sym[i]); i += 1
            new_vocab[tuple(out)] = c
        vocab = new_vocab
    return merges

def bpe_encode(word, merges):
    sym = list(word) + ["</w>"]
    rank = {m: i for i, m in enumerate(merges)}
    while True:
        pairs = [(rank.get((a, b), 1e9), i) for i, (a, b) in enumerate(zip(sym, sym[1:]))]
        r, i = min(pairs, default=(1e9, -1))
        if r == 1e9:
            return sym
        sym = sym[:i] + [sym[i] + sym[i + 1]] + sym[i + 2:]   # 按训练时的合并顺序（rank 最小优先）合并
```

- 编码时必须**按训练时学到的合并顺序**应用，而不是贪心地找最长匹配。
- 现代 tokenizer 在**字节级**做 BPE（GPT-2 起），任何字符串都能编码，不会出现未知词；并先用正则做预切分（按空格、数字、标点），合并不跨越预切分的边界。
- 实际实现用优先队列和增量更新 pair 计数，复杂度远低于上面每次全量重算的写法。

OJ：[BPE 训练](/interview/oj/#bpe)

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
贪心：prefill 一次，取最后位置 argmax，decode 每步只喂新 token、位置递增、传递缓存，已结束序列填 EOS。采样顺序：重复惩罚（正除负乘）→ 温度 → top-k → top-p（保留首次达到 p 的最小集合，至少一个）→ multinomial。beam search：每步从 beam×V 中选 top-beam，结束的移出，得分除以 `len^α` 避免偏好短句。投机解码：以 `min(1, p/q)` 接受草稿 token，拒绝时从 `norm(max(0, p−q))` 重采样并停止，全接受时再从目标模型采一个；`min(p,q) + max(0,p−q) = p` 保证无损。BPE：统计相邻对频次、合并最高频的对、重复；编码时按合并顺序应用，现代做法是字节级 + 正则预切分。
</div>
