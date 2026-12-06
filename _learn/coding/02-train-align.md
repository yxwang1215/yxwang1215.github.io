---
title: 手撕训练与对齐
dir: coding
order: 2
node: 训练与对齐
topics: [alignment-code]
lead: 后训练岗的手撕题几乎都围绕“怎么从 logits 算出正确的损失”：序列 logprob 的错位、哪些 token 参与损失、优势怎么算、KL 怎么估计、平均怎么做。这一篇逐个写出 SFT、DPO、PPO、GRPO、奖励模型的损失，以及 AdamW、学习率调度、最小训练循环和 DDP 的骨架。
goals:
  - 写对序列 logprob（错位一位、mask 掉 prompt 和 padding）。
  - 写出 DPO、PPO（含 GAE 与价值损失）、GRPO、BT 奖励模型的损失，并说出每个超参数的作用。
  - 手写 AdamW 一步、梯度裁剪和 warmup + cosine 调度。
  - 写出带 AMP、梯度累积、checkpoint 的训练循环和 DDP 最小示例。
sections:
  - {t: "序列 logprob（错位、mask）", id: logprob}
  - {t: "SFT loss mask", id: sft}
  - {t: "DPO loss、隐式奖励与偏好准确率", id: dpo}
  - {t: "PPO clip 目标、GAE、价值损失", id: ppo}
  - {t: "GRPO 组内优势、k3 KL、token 级与序列级平均", id: grpo}
  - {t: "奖励模型 Bradley–Terry 损失", id: rm}
  - {t: "AdamW、梯度裁剪、学习率 warmup + cosine", id: optim}
  - {t: "最小训练循环：数据加载、AMP、梯度累积、checkpoint", id: loop}
  - {t: "DDP 最小示例（init_process_group、DistributedSampler）", id: ddp}
---

## 序列 logprob {#logprob}

自回归模型在位置 t 的 logits 预测的是位置 t+1 的 token，所以要**错开一位**：

```python
import torch, torch.nn.functional as F

def token_logprobs(logits, input_ids):
    # logits: [B, T, V]  input_ids: [B, T] → 每个 token（从第 2 个开始）的 log p，形状 [B, T-1]
    logits = logits[:, :-1].float()               # 位置 0..T-2 的预测
    target = input_ids[:, 1:]                     # 对应的真实 token 1..T-1
    return torch.gather(F.log_softmax(logits, -1), 2, target.unsqueeze(-1)).squeeze(-1)

def seq_logprob(logits, input_ids, loss_mask):
    # loss_mask: [B, T]，回答部分为 1（prompt 与 padding 为 0）；同样要错位
    lp = token_logprobs(logits, input_ids)
    m = loss_mask[:, 1:].to(lp.dtype)
    return (lp * m).sum(-1)                       # 每条序列回答部分的 log p 之和
```

- 最常见的 bug：mask 没有跟着错位，导致多算或少算一个 token。
- 显存优化：词表很大时 `log_softmax` 会生成 `[B, T, V]` 的 fp32 张量；可以用 `logits.gather - logsumexp(logits)` 逐块计算，避免保存完整的 log_softmax。

## SFT loss mask {#sft}

SFT 只在**回答**的 token 上计算损失，prompt（系统提示、用户输入）和 padding 不算：

```python
def build_labels(prompt_ids, answer_ids, pad_id, max_len, ignore=-100):
    ids = (prompt_ids + answer_ids)[:max_len]
    labels = ([ignore] * len(prompt_ids) + answer_ids)[:max_len]
    pad = max_len - len(ids)
    return ids + [pad_id] * pad, labels + [ignore] * pad

def sft_loss(logits, labels):
    # Hugging Face 约定：labels 与 input_ids 对齐，内部错位
    return F.cross_entropy(logits[:, :-1].flatten(0, 1).float(), labels[:, 1:].flatten(), ignore_index=-100)
```

- 多轮对话：每一轮 assistant 的回答都算损失，user 和 tool 的消息都 mask 掉。
- 回答末尾的结束 token（EOS 或 `<|im_end|>`）**必须算损失**，否则模型学不会停止。
- 平均方式：按全 batch 的有效 token 数平均（长回答权重大）还是先按样本平均再平均（每条样本权重相同），会影响长短回答的相对权重，要和框架保持一致。

## DPO {#dpo}

```python
def dpo_loss(pc, pr, rc, rr, beta=0.1):
    # pc / pr：策略模型在 chosen / rejected 上的序列 logprob [B]；rc / rr：参考模型的（不求梯度）
    chosen_reward = beta * (pc - rc)              # 隐式奖励 r = β·log(π/π_ref)
    rejected_reward = beta * (pr - rr)
    logits = chosen_reward - rejected_reward
    loss = -F.logsigmoid(logits).mean()
    acc = (logits > 0).float().mean()             # 偏好准确率：隐式奖励把 chosen 排在前面的比例
    margin = logits.mean()
    return loss, chosen_reward.detach().mean(), rejected_reward.detach().mean(), acc, margin
```

- 序列 logprob 用**求和**而不是平均（原论文的推导基于整条序列的概率）；有的变体（SimPO）用长度平均并去掉参考模型。
- β 越大，越接近参考模型（KL 约束越强）；β 越小，越激进。常用 0.1 左右。
- 参考模型的 logprob 可以预先算好缓存，训练时不用再跑一遍参考模型。
- 监控：chosen 和 rejected 的隐式奖励都在下降（likelihood displacement）时，说明模型在压低两者、而不是提升 chosen。

OJ：[DPO 损失](/interview/oj/#dpo)

## PPO {#ppo}

### GAE

```python
def gae(rewards, values, gamma=1.0, lam=0.95):
    # rewards, values: [T]（单条轨迹；values 是每个状态的价值估计，终止后价值为 0）
    T = rewards.size(0)
    adv = torch.zeros(T)
    last = 0.0
    for t in reversed(range(T)):
        next_v = values[t + 1] if t + 1 < T else 0.0
        delta = rewards[t] + gamma * next_v - values[t]     # TD 误差
        last = delta + gamma * lam * last
        adv[t] = last
    returns = adv + values                                   # 价值函数的回归目标
    return adv, returns
```

在 LLM 中通常只有最后一个 token 有奖励模型给的奖励，其余 token 的奖励是 `−β·KL` 的逐 token 惩罚。`λ` 在偏差（λ 小，更依赖价值估计）和方差（λ 大，更依赖实际回报）之间权衡。

### clip 目标与价值损失

```python
def ppo_loss(logp, old_logp, adv, values, old_values, returns, mask, clip=0.2, vclip=0.2, vcoef=0.5):
    # 所有张量形状 [B, T]，mask 为回答 token
    ratio = (logp - old_logp).exp()
    adv = (adv - adv[mask.bool()].mean()) / (adv[mask.bool()].std() + 1e-8)     # 优势归一化
    pg = -torch.min(ratio * adv, ratio.clamp(1 - clip, 1 + clip) * adv)
    v_clipped = old_values + (values - old_values).clamp(-vclip, vclip)
    vf = 0.5 * torch.max((values - returns) ** 2, (v_clipped - returns) ** 2)   # 价值裁剪
    masked_mean = lambda x: (x * mask).sum() / mask.sum()
    return masked_mean(pg) + vcoef * masked_mean(vf)
```

- `min(ratio·A, clip(ratio)·A)`：优势为正时限制 ratio 不超过 `1+ε`，为负时不低于 `1−ε`，防止一次更新偏离旧策略太远。
- `old_logp` 是**采样时**的策略算出的，在整个 PPO epoch 内固定；第一个 mini-batch 时 ratio 应该恰好为 1，可以用来检查实现。

OJ：[GAE](/interview/oj/#gae)

## GRPO {#grpo}

```python
def grpo_loss(logp, old_logp, ref_logp, rewards, mask, G, clip=0.2, beta=0.04, level="token"):
    # logp 等: [B*G, T]；rewards: [B*G]，同一个 prompt 的 G 个回答相邻
    r = rewards.view(-1, G)
    adv = ((r - r.mean(1, keepdim=True)) / (r.std(1, keepdim=True) + 1e-6)).view(-1, 1)   # 组内归一化，整条回答共享
    ratio = (logp - old_logp).exp()
    pg = -torch.min(ratio * adv, ratio.clamp(1 - clip, 1 + clip) * adv)
    # k3 估计：KL(π‖π_ref) ≈ exp(ref − logp) − (ref − logp) − 1，恒非负、无偏
    d = ref_logp - logp
    kl = d.exp() - d - 1
    per_tok = (pg + beta * kl) * mask
    if level == "token":                         # DAPO：所有 token 一起平均，长回答权重大
        return per_tok.sum() / mask.sum()
    return (per_tok.sum(1) / mask.sum(1)).mean() # 原始 GRPO：先每条序列内平均，再对序列平均
```

- 同一组全对或全错时 std 为 0、优势为 0，没有梯度（DAPO 的动态采样会过滤掉这些组）。
- Dr. GRPO 去掉了除以 std 和按长度平均，以消除对难度和长度的偏置。
- **序列级平均**让每条回答权重相同，长回答里每个 token 的梯度被稀释，长的错误回答惩罚不够，容易导致长度膨胀；**token 级平均**避免了这个问题。

OJ：[GRPO](/interview/oj/#grpo)

## 奖励模型 BT 损失 {#rm}

```python
def bt_loss(r_chosen, r_rejected, margin=None):
    # r_*: [B]，奖励模型在最后一个有效 token 上输出的标量
    diff = r_chosen - r_rejected
    if margin is not None:                      # Llama 2：偏好强度越大，要求的分差越大
        diff = diff - margin
    return -F.logsigmoid(diff).mean(), (r_chosen > r_rejected).float().mean()

def last_token_reward(hidden, value_head, attn_mask):
    # hidden: [B, T, D]；取每条序列最后一个非 padding 位置（右 padding 时）
    idx = attn_mask.sum(1) - 1
    return value_head(hidden[torch.arange(hidden.size(0)), idx]).squeeze(-1)
```

Bradley–Terry 模型：`P(chosen ≻ rejected) = σ(r_c − r_r)`，最大化它的对数似然。奖励只有相对意义，加任意常数不变，所以常对奖励做归一化或加一个小的 `r²` 正则。取“最后一个 token”时要注意左 padding 和右 padding 的区别。

## 优化器与调度 {#optim}

```python
@torch.no_grad()
def adamw_step(p, g, m, v, t, lr, b1=0.9, b2=0.95, eps=1e-8, wd=0.1):
    m.mul_(b1).add_(g, alpha=1 - b1)                        # 一阶矩
    v.mul_(b2).addcmul_(g, g, value=1 - b2)                 # 二阶矩
    m_hat, v_hat = m / (1 - b1 ** t), v / (1 - b2 ** t)     # 偏差修正，t 从 1 开始
    p.mul_(1 - lr * wd)                                     # 解耦权重衰减：直接作用于参数，不进入 m、v
    p.addcdiv_(m_hat, v_hat.sqrt() + eps, value=-lr)

def clip_grad_norm(params, max_norm):
    grads = [p.grad for p in params if p.grad is not None]
    total = torch.norm(torch.stack([g.norm(2) for g in grads]), 2)   # 全局范数
    coef = (max_norm / (total + 1e-6)).clamp(max=1.0)
    for g in grads:
        g.mul_(coef)
    return total

def lr_at(step, max_lr, warmup, total, min_ratio=0.1):
    import math
    if step < warmup:
        return max_lr * (step + 1) / warmup
    prog = (step - warmup) / max(1, total - warmup)
    return max_lr * (min_ratio + (1 - min_ratio) * 0.5 * (1 + math.cos(math.pi * prog)))
```

- AdamW 与 Adam + L2 的区别：L2 正则加在梯度上，会被二阶矩缩放，大梯度的参数衰减变弱；AdamW 直接衰减参数。
- Norm 层的增益和偏置、embedding 通常不做权重衰减。
- 梯度裁剪按**全局范数**，不是逐参数裁剪；它要在梯度累积结束、优化器更新之前做，AMP 下要先 `unscale_`。

OJ：[AdamW](/interview/oj/#adamw) · [Warmup + Cosine](/interview/oj/#lr-schedule)

## 最小训练循环 {#loop}

```python
def train(model, loader, opt, sched, steps, accum=4, ckpt_every=1000, path="ckpt.pt"):
    model.train()
    it = iter(loader)
    for step in range(steps):
        opt.zero_grad(set_to_none=True)
        for _ in range(accum):                                   # 梯度累积：等效 batch = micro × accum
            batch = next(it)
            with torch.autocast("cuda", dtype=torch.bfloat16):   # bf16 不需要 GradScaler
                logits = model(batch["input_ids"].cuda())
                loss = sft_loss(logits, batch["labels"].cuda()) / accum
            loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step(); sched.step()
        if (step + 1) % ckpt_every == 0:
            torch.save({"model": model.state_dict(), "opt": opt.state_dict(),
                        "sched": sched.state_dict(), "step": step + 1}, path)
```

- 损失除以 `accum`，使累积后的梯度等于大 batch 的平均梯度（更严格的做法是按全局有效 token 数归一化）。
- fp16 需要 `GradScaler`（动态 loss scaling）：`scaler.scale(loss).backward()`、`scaler.unscale_(opt)` 后裁剪、`scaler.step(opt)`、`scaler.update()`；bf16 动态范围与 fp32 相同，不需要。
- checkpoint 要保存优化器状态、调度器、步数、数据加载的位置和随机数状态，才能精确续训。

## DDP 最小示例 {#ddp}

```python
import os, torch.distributed as dist
from torch.nn.parallel import DistributedDataParallel as DDP
from torch.utils.data import DataLoader, DistributedSampler

def main():
    dist.init_process_group("nccl")                      # torchrun 设置 RANK / WORLD_SIZE / LOCAL_RANK
    local = int(os.environ["LOCAL_RANK"]); torch.cuda.set_device(local)
    model = DDP(build_model().cuda(), device_ids=[local])
    sampler = DistributedSampler(dataset, shuffle=True)  # 每个 rank 拿到不重叠的一份数据
    loader = DataLoader(dataset, batch_size=8, sampler=sampler)
    opt = torch.optim.AdamW(model.parameters(), lr=3e-4)
    for epoch in range(3):
        sampler.set_epoch(epoch)                         # 否则每个 epoch 的打乱顺序都一样
        for batch in loader:
            loss = model(**batch).loss
            opt.zero_grad(); loss.backward(); opt.step() # backward 时按桶 all-reduce 梯度，与计算重叠
    if dist.get_rank() == 0:
        torch.save(model.module.state_dict(), "final.pt")    # 只在 rank 0 保存，取 .module
    dist.destroy_process_group()

# 启动：torchrun --nproc_per_node=8 train.py
```

- 梯度累积时，前几个 micro-batch 用 `with model.no_sync():` 跳过 all-reduce，只在最后一个同步，节省通信。
- 每个 rank 的随机种子、数据顺序要可控；日志和保存只在 rank 0 做。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
logprob：`logits[:, :-1]` 对 `ids[:, 1:]` 取 gather，mask 同样错位。SFT 只在回答（含 EOS）上算损失。DPO：`−logσ(β[(π_c−ref_c) − (π_r−ref_r)])`，序列 logprob 求和，准确率是隐式奖励差 > 0 的比例。PPO：GAE 反向递推 `δ = r + γV' − V`，`A = δ + γλA'`；损失 `−min(ρA, clip(ρ)A)` 加裁剪的价值损失，第一步 ρ 应为 1。GRPO：组内 `(r−mean)/std` 共享给整条回答，k3 KL `e^d − d − 1`（d = ref − logp），token 级平均避免长度偏置。BT：`−logσ(r_c − r_r)`，取最后一个有效 token。AdamW：偏差修正 + 解耦衰减；全局范数裁剪；warmup 线性、cosine 衰减到最小值。训练循环：bf16 autocast、loss/accum、裁剪、保存优化器与调度器状态。DDP：init_process_group + DistributedSampler（每 epoch set_epoch）+ DDP 包装，rank 0 保存 `.module`。
</div>
