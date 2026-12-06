---
title: 手撕模型组件
dir: coding
order: 1
node: 模型组件（必会）
topics: [modules]
lead: 手撕题考的不是背代码，而是对张量形状、mask 和数值稳定性的掌握。这一篇把面试最常考的十个模型组件逐个写一遍：每个给出最小可运行的 PyTorch 实现、形状注释和最容易写错的地方，并链接到本站 OJ 上对应的判题。
goals:
  - 不看资料写出 MHA / GQA、各种 mask、RoPE、RMSNorm、SwiGLU 和完整的 Pre-Norm decoder。
  - 写出数值稳定的 softmax / log-softmax / 交叉熵，处理 ignore_index。
  - 写出带 KV cache 的增量注意力、MoE top-k 路由与负载均衡损失、LoRA 线性层。
  - 每段代码都能说出张量形状的变化和常见 bug。
sections:
  - {t: "Scaled dot-product attention、MHA、GQA/MQA、cross-attention", id: attn}
  - {t: "因果 mask、padding mask、packing 下的文档 mask", id: mask}
  - {t: "RoPE（交错写法与 rotate_half 写法）", id: rope}
  - {t: "LayerNorm、RMSNorm、SwiGLU/GeLU FFN", id: norm-ffn}
  - {t: "Transformer Block（Pre-Norm）与完整 decoder 前向", id: block}
  - {t: "数值稳定 softmax、log-softmax、交叉熵（含 ignore_index）", id: softmax}
  - {t: "带 KV cache 的注意力（增量 decode）", id: kv}
  - {t: "MoE top-k 路由 + 辅助损失", id: moe}
  - {t: "LoRA 线性层（前向与合并）", id: lora}
  - {t: "Embedding + tied lm_head", id: tied}
---

约定：`B` batch，`T` 序列长度，`D` 隐藏维度，`H` 注意力头数，`Hkv` KV 头数，`d = D / H` 每头维度。所有代码只依赖 `torch`。

## 注意力 {#attn}

### Scaled dot-product attention

```python
import math, torch, torch.nn as nn, torch.nn.functional as F

def sdpa(q, k, v, mask=None):
    # q: [B, H, Tq, d]   k, v: [B, H, Tk, d]   mask: True 表示“可以看”，可广播到 [B, H, Tq, Tk]
    scores = q @ k.transpose(-2, -1) / math.sqrt(q.size(-1))      # [B, H, Tq, Tk]
    if mask is not None:
        scores = scores.masked_fill(~mask, float("-inf"))
    return torch.softmax(scores, dim=-1) @ v                       # [B, H, Tq, d]
```

除以 √d 是为了让点积的方差不随维度增大，避免 softmax 饱和、梯度消失。

### MHA 与 GQA / MQA

```python
class Attention(nn.Module):
    def __init__(self, D, H, Hkv=None):
        super().__init__()
        self.H, self.Hkv = H, Hkv or H               # Hkv == H: MHA；Hkv == 1: MQA；之间: GQA
        self.d = D // H
        self.q = nn.Linear(D, H * self.d, bias=False)
        self.kv = nn.Linear(D, 2 * self.Hkv * self.d, bias=False)
        self.o = nn.Linear(H * self.d, D, bias=False)

    def forward(self, x, mask=None, ctx=None):
        B, T, _ = x.shape
        src = x if ctx is None else ctx                # ctx 不为空即 cross-attention
        q = self.q(x).view(B, T, self.H, self.d).transpose(1, 2)
        k, v = self.kv(src).view(B, src.size(1), 2, self.Hkv, self.d).unbind(2)
        k, v = k.transpose(1, 2), v.transpose(1, 2)    # [B, Hkv, Tk, d]
        rep = self.H // self.Hkv
        k, v = k.repeat_interleave(rep, 1), v.repeat_interleave(rep, 1)   # 每组 rep 个 Q 头共享一个 KV 头
        y = sdpa(q, k, v, mask)                        # [B, H, T, d]
        return self.o(y.transpose(1, 2).reshape(B, T, -1))
```

- **GQA 的关键**是 `repeat_interleave` 沿头维复制：第 `i` 个 Q 头对应第 `i // rep` 个 KV 头。用 `repeat` 会得到错误的对应关系。
- **cross-attention**：Q 来自当前序列，K/V 来自另一个序列（编码器输出或图像特征），mask 只需处理 K 侧的 padding。
- 常见错误：`view` 之前没有 `transpose` 回来导致头和时间维混在一起；`transpose` 之后直接 `view` 报非连续错误，要用 `reshape` 或先 `contiguous()`。

OJ：[多头注意力](/interview/oj/#mha) · [GQA](/interview/oj/#gqa) · [Padding Mask 与 Cross-Attention](/interview/oj/#attn-padding-mask)

## Mask {#mask}

```python
def causal_mask(T, device=None):
    return torch.tril(torch.ones(T, T, dtype=torch.bool, device=device))     # [T, T]，下三角为 True

def padding_mask(lengths, T):
    # lengths: [B]，每条序列的有效长度 → [B, 1, 1, T]，屏蔽被看的 key 位置
    return (torch.arange(T, device=lengths.device)[None, :] < lengths[:, None])[:, None, None, :]

def doc_mask(doc_ids):
    # packing：一条序列里拼了多篇文档，doc_ids: [B, T]，只允许看同一文档内、且不在未来的 token
    same = doc_ids[:, :, None] == doc_ids[:, None, :]                       # [B, T, T]
    return (same & causal_mask(doc_ids.size(1), doc_ids.device))[:, None]   # [B, 1, T, T]
```

- 因果 mask 和 padding mask 用**与**组合：`causal[None, None] & padding_mask(...)`。
- **全被屏蔽的行**（例如左 padding 的 query 行）softmax 会得到 NaN（全是 -inf）。做法是对这些行填一个有限的极小值，或计算后把 NaN 置 0；也可以只屏蔽 key，不屏蔽 padding 的 query，最后在损失里忽略这些位置。
- packing 时位置编码也要按文档重置（position_ids 从 0 重新计数），否则后面的文档拿到错误的位置。

OJ：[因果注意力](/interview/oj/#attention) · [变长打包注意力](/interview/oj/#varlen-attention) · [滑动窗口注意力](/interview/oj/#sliding-window)

## RoPE {#rope}

RoPE 把每对维度看成一个复数，乘以角度为 `pos · θ_i` 的旋转，`θ_i = base^(−2i/d)`。两种写法的区别只在“哪两个维度组成一对”。

```python
def rope_cache(T, d, base=10000.0, device=None):
    inv = base ** (-torch.arange(0, d, 2, device=device).float() / d)       # [d/2]
    ang = torch.arange(T, device=device).float()[:, None] * inv[None]       # [T, d/2]
    return ang.cos(), ang.sin()

def rope_rotate_half(x, cos, sin):
    # GPT-NeoX / Hugging Face Llama 写法：前一半与后一半配对 (x_i, x_{i+d/2})
    cos, sin = torch.cat([cos, cos], -1), torch.cat([sin, sin], -1)         # [T, d]
    x1, x2 = x.chunk(2, dim=-1)
    return x * cos + torch.cat([-x2, x1], dim=-1) * sin

def rope_interleaved(x, cos, sin):
    # RoFormer 原论文 / GPT-J / Meta 原版 Llama（复数实现）写法：相邻两维配对 (x_{2i}, x_{2i+1})
    x1, x2 = x[..., 0::2], x[..., 1::2]
    out = torch.stack([x1 * cos - x2 * sin, x1 * sin + x2 * cos], dim=-1)
    return out.flatten(-2)
```

- 两种写法在数学上等价，但**权重不能混用**：用一种写法训练的模型换另一种写法推理会出错（需要对 Q、K 投影的输出维度做重排）。
- RoPE 只作用于 Q 和 K，不作用于 V。
- 增量解码时要用**绝对位置**取 cos/sin（第 t 步用位置 t），而不是从 0 开始。

OJ：[RoPE](/interview/oj/#rope) · [解码一步：RoPE + GQA KV Cache](/interview/oj/#decode-rope-gqa)

## Norm 与 FFN {#norm-ffn}

```python
class RMSNorm(nn.Module):
    def __init__(self, D, eps=1e-6):
        super().__init__(); self.w = nn.Parameter(torch.ones(D)); self.eps = eps
    def forward(self, x):
        x32 = x.float()                                         # 在 fp32 里算方差，防止 bf16 下溢
        y = x32 * torch.rsqrt(x32.pow(2).mean(-1, keepdim=True) + self.eps)
        return (y * self.w).to(x.dtype)

class LayerNorm(nn.Module):
    def __init__(self, D, eps=1e-5):
        super().__init__(); self.w = nn.Parameter(torch.ones(D)); self.b = nn.Parameter(torch.zeros(D)); self.eps = eps
    def forward(self, x):
        mu = x.mean(-1, keepdim=True); var = x.var(-1, keepdim=True, unbiased=False)   # 有偏方差
        return (x - mu) / torch.sqrt(var + self.eps) * self.w + self.b

class SwiGLU(nn.Module):
    def __init__(self, D, F_):                                  # F_ 常取 8/3·D 再对齐到 64 或 256 的倍数
        super().__init__()
        self.gate, self.up = nn.Linear(D, F_, bias=False), nn.Linear(D, F_, bias=False)
        self.down = nn.Linear(F_, D, bias=False)
    def forward(self, x):
        return self.down(F.silu(self.gate(x)) * self.up(x))

class GeLUFFN(nn.Module):
    def __init__(self, D, F_):
        super().__init__(); self.fc1, self.fc2 = nn.Linear(D, F_), nn.Linear(F_, D)
    def forward(self, x):
        return self.fc2(F.gelu(self.fc1(x)))
```

- RMSNorm 去掉了减均值和偏置，只做按均方根缩放，计算更省，效果与 LayerNorm 相当。
- LayerNorm 用**有偏方差**（`unbiased=False`），`torch.var` 默认是无偏的，这是常见的对不上参考实现的原因。
- SwiGLU 有三个矩阵，为了和两矩阵 FFN（中间维 4D）参数量相同，中间维取 `8/3·D`。

OJ：[RMSNorm 与 LayerNorm](/interview/oj/#rmsnorm) · [SwiGLU](/interview/oj/#swiglu)

## Pre-Norm Block 与 decoder 前向 {#block}

```python
class Block(nn.Module):
    def __init__(self, D, H, Hkv, F_):
        super().__init__()
        self.n1, self.attn = RMSNorm(D), Attention(D, H, Hkv)
        self.n2, self.ffn = RMSNorm(D), SwiGLU(D, F_)
    def forward(self, x, mask):
        x = x + self.attn(self.n1(x), mask)        # 残差加在 norm 之外
        return x + self.ffn(self.n2(x))

class Decoder(nn.Module):
    def __init__(self, V, D, H, Hkv, F_, L):
        super().__init__()
        self.emb = nn.Embedding(V, D)
        self.blocks = nn.ModuleList(Block(D, H, Hkv, F_) for _ in range(L))
        self.norm = RMSNorm(D)
        self.head = nn.Linear(D, V, bias=False)
    def forward(self, idx):                         # idx: [B, T]
        x = self.emb(idx)
        mask = causal_mask(idx.size(1), idx.device)
        for blk in self.blocks:
            x = blk(x, mask)
        return self.head(self.norm(x))              # [B, T, V]；最后一层后还有一个 norm
```

这里为了简洁省略了 RoPE（实际在 `Attention.forward` 里对 q、k 施加）。**Pre-Norm**（先 norm 再进子层，残差直接相加）比 Post-Norm 训练更稳定，是现在的标准；代价是最后要加一个 final norm。

OJ：[Decoder Block](/interview/oj/#decoder-block) · [完整 GPT 前向](/interview/oj/#gpt-forward) · [Encoder Block](/interview/oj/#encoder-block)

## softmax 与交叉熵 {#softmax}

```python
def softmax(x, dim=-1):
    x = x - x.max(dim=dim, keepdim=True).values          # 减最大值，exp 不会溢出，结果不变
    e = x.exp()
    return e / e.sum(dim=dim, keepdim=True)

def log_softmax(x, dim=-1):
    m = x.max(dim=dim, keepdim=True).values
    return x - m - (x - m).exp().sum(dim=dim, keepdim=True).log()    # logsumexp 技巧

def cross_entropy(logits, target, ignore_index=-100):
    # logits: [N, V]  target: [N]
    logp = log_softmax(logits.float(), -1)
    valid = target != ignore_index
    t = target.clamp(min=0)                                          # 避免用 -100 去索引
    nll = -logp.gather(-1, t[:, None]).squeeze(-1)
    return (nll * valid).sum() / valid.sum().clamp(min=1)            # 只在有效位置上平均
```

- 不要写 `softmax(x).log()`：小概率会下溢成 0，log 得到 -inf。
- 交叉熵按**有效 token 数**平均，而不是按全部位置；梯度累积时要注意每个 micro-batch 的有效 token 数不同，正确做法是用全局有效 token 数做分母。
- logits 先转 fp32 再算，bf16 下的 logsumexp 误差很大。

OJ：[Softmax](/interview/oj/#softmax) · [交叉熵](/interview/oj/#cross-entropy)

## 带 KV cache 的注意力 {#kv}

```python
class CachedAttention(Attention):
    def forward(self, x, cache=None, pos=0):
        # x: [B, t, D]，t 为本步新 token 数（prefill 时 t=T，decode 时 t=1）；cache: (k, v) 或 None
        B, t, _ = x.shape
        q = self.q(x).view(B, t, self.H, self.d).transpose(1, 2)
        k, v = self.kv(x).view(B, t, 2, self.Hkv, self.d).unbind(2)
        k, v = k.transpose(1, 2), v.transpose(1, 2)
        # 实际实现在这里对 q、k 施加 RoPE，位置为 pos .. pos + t - 1
        if cache is not None:
            k, v = torch.cat([cache[0], k], 2), torch.cat([cache[1], v], 2)
        new_cache = (k, v)                                   # 缓存的是复制前的 Hkv 个头
        rep = self.H // self.Hkv
        kk, vv = k.repeat_interleave(rep, 1), v.repeat_interleave(rep, 1)
        Tk = kk.size(2)
        # 新 token i（绝对位置 pos + i）只能看 key 位置 ≤ pos + i
        mask = torch.arange(Tk, device=x.device)[None, :] <= (pos + torch.arange(t, device=x.device))[:, None]
        y = sdpa(q, kk, vv, mask)
        return self.o(y.transpose(1, 2).reshape(B, t, -1)), new_cache
```

- 缓存 **GQA 复制之前**的 K/V，这正是 GQA 省显存的地方。
- prefill 时 `t = T` 需要因果 mask；decode 时 `t = 1`，新 token 可以看全部缓存，mask 全为真。上面的写法统一处理了两种情况。
- 生产实现会预分配固定长度的缓存（或分页），而不是每步 `cat`，后者每步都要拷贝整个缓存。

OJ：[带 KV Cache 的增量解码](/interview/oj/#kv-decode) · [PagedAttention 解码](/interview/oj/#paged-attention)

## MoE 路由 {#moe}

```python
class MoE(nn.Module):
    def __init__(self, D, F_, E, k):
        super().__init__()
        self.router = nn.Linear(D, E, bias=False)
        self.experts = nn.ModuleList(SwiGLU(D, F_) for _ in range(E))
        self.E, self.k = E, k

    def forward(self, x):                                   # x: [N, D]（先把 B、T 展平）
        probs = torch.softmax(self.router(x).float(), -1)   # [N, E]
        w, idx = probs.topk(self.k, dim=-1)                 # [N, k]
        w = (w / w.sum(-1, keepdim=True)).to(x.dtype)       # 归一化 top-k 权重（不同模型做法不同）
        out = torch.zeros_like(x)
        for e in range(self.E):
            tok, slot = (idx == e).nonzero(as_tuple=True)   # 路由到专家 e 的 token 及其在 top-k 中的位置
            if tok.numel():
                out.index_add_(0, tok, self.experts[e](x[tok]) * w[tok, slot, None])
        # Switch 风格负载均衡损失：E · Σ_e f_e · P_e
        f = torch.zeros(self.E, device=x.device).scatter_add_(0, idx.flatten(), torch.ones(idx.numel(), device=x.device)) / idx.numel()
        P = probs.mean(0)
        aux = self.E * (f * P).sum()
        return out, aux
```

- `f_e` 是实际分到专家 e 的 token 比例（不可导），`P_e` 是路由概率的平均（可导），两者相乘让梯度推动路由概率趋向均匀。完全均衡时 `aux = 1`。
- 循环专家的写法便于讲清楚逻辑；实际实现按专家排序 token 后做 grouped GEMM，专家并行时还要 all-to-all。
- DeepSeek-V3 的无辅助损失做法：给每个专家一个偏置，只用于选 top-k、不进入权重，按负载动态调整偏置。

OJ：[MoE 路由与负载均衡损失](/interview/oj/#moe-router)

## LoRA 线性层 {#lora}

```python
class LoRALinear(nn.Module):
    def __init__(self, base: nn.Linear, r=8, alpha=16, dropout=0.0):
        super().__init__()
        self.base = base
        for p in self.base.parameters():
            p.requires_grad_(False)                                   # 冻结原权重
        self.A = nn.Parameter(torch.randn(r, base.in_features) / math.sqrt(base.in_features))
        self.B = nn.Parameter(torch.zeros(base.out_features, r))      # B 置零：初始时 ΔW = 0
        self.scale, self.drop = alpha / r, nn.Dropout(dropout)
        self.merged = False

    def forward(self, x):
        y = self.base(x)
        if not self.merged:
            y = y + (self.drop(x) @ self.A.T @ self.B.T) * self.scale
        return y

    @torch.no_grad()
    def merge(self):                                                  # 推理前合并，无额外延迟
        if not self.merged:
            self.base.weight += (self.B @ self.A) * self.scale
            self.merged = True
```

- A 随机、B 为零，保证训练开始时模型输出不变；反过来（A 为零）则 B 的梯度为零，训练不动。
- `scale = alpha / r`，改变 r 时不需要重调学习率太多。
- 合并后再训练或卸载 LoRA 时，需要能反向减去（`unmerge`）。

OJ 上与此相关的是线性层与训练题；面试中常要求同时写出前向和 `merge`。

## Embedding 与 tied lm_head {#tied}

```python
class TiedLM(nn.Module):
    def __init__(self, V, D):
        super().__init__()
        self.emb = nn.Embedding(V, D)
        self.head = nn.Linear(D, V, bias=False)
        self.head.weight = self.emb.weight            # 共享同一个 Parameter，形状都是 [V, D]
    def forward(self, h):                             # h: [B, T, D]，最后一层 norm 之后的隐藏状态
        return self.head(h)                           # 等价于 h @ emb.weight.T
```

- 权重共享能省下 `V·D` 个参数（词表 15 万、D=4096 时约 6 亿），小模型常用；大模型多数不共享，因为输入和输出两端的最优表示不完全相同。
- 共享时注意初始化和缩放：有的实现把 embedding 输出乘以 `√D`（Gemma）。
- 保存和加载 checkpoint 时，共享参数只存一份；分布式切分（TP）时 embedding 和 head 要用相同的切分方式。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
注意力：`softmax(QKᵀ/√d)·V`，GQA 用 `repeat_interleave` 沿头维复制 KV，cross-attention 的 K/V 来自另一序列。mask 用布尔与组合，注意全屏蔽行的 NaN，packing 用文档 ID 生成块对角因果 mask 并重置位置。RoPE 两种配对方式（前后半 vs 相邻）等价但权重不能混用，只作用于 Q、K，解码用绝对位置。RMSNorm 在 fp32 里算均方根，LayerNorm 用有偏方差；SwiGLU 三矩阵、中间维 8/3·D。Pre-Norm：`x + f(norm(x))`，最后加 final norm。softmax 减最大值，log-softmax 用 logsumexp，交叉熵按有效 token 数平均、处理 ignore_index。KV cache 存复制前的 Hkv 个头，按绝对位置做 mask。MoE：softmax → top-k → 归一化 → 分发 → 加权求和，辅助损失 `E·Σ f_e·P_e`。LoRA：A 随机 B 为零，`scale = alpha/r`，推理前合并。tied head：`head.weight = emb.weight`。
</div>
