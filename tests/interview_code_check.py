"""Run every Python snippet in the interview coding notes and check it against references.
Usage: python tests/interview_code_check.py   (needs torch, pyyaml)"""
import re, itertools, random, yaml, torch, torch.nn as nn, torch.nn.functional as F
from pathlib import Path
torch.set_num_threads(2); torch.manual_seed(0)
ROOT = Path(__file__).resolve().parents[1]
ns = {'torch': torch, 'nn': nn, 'F': F}
for name in ['coding', 'inference']:
    data = yaml.safe_load((ROOT / '_data/interview' / f'{name}.yml').read_text())
    for t in data['topics']:
        for q in t.get('questions', []):
            for code in re.findall(r'```python\n(.*?)```', q['a'], re.S):
                exec(code, ns)
ok = []
def check(name, cond): assert cond, name; ok.append(name)

# Attention vs SDPA, MHA and GQA
for kv in [8, 2]:
    m = ns['Attention'](64, 8, kv); x = torch.randn(2, 10, 64)
    B, T = 2, 10
    q = m.wq(x).view(B, T, 8, 8).transpose(1, 2)
    k = m.wk(x).view(B, T, kv, 8).transpose(1, 2).repeat_interleave(8 // kv, 1)
    v = m.wv(x).view(B, T, kv, 8).transpose(1, 2).repeat_interleave(8 // kv, 1)
    ref = m.wo(F.scaled_dot_product_attention(q, k, v, is_causal=True).transpose(1, 2).reshape(B, T, -1))
    check(f'attention kv={kv}', torch.allclose(m(x), ref, atol=1e-5))
# RoPE: relative-position property
cos, sin = ns['rope_cache'](32, 16)
qv, kv_ = torch.randn(16), torch.randn(16)
def rot(vec, pos): return ns['apply_rope'](vec.view(1, 1, 1, 16).expand(1, 1, 32, 16), cos, sin)[0, 0, pos]
check('rope relative', abs(rot(qv, 7) @ rot(kv_, 3) - rot(qv, 14) @ rot(kv_, 10)) < 1e-4)
# RMSNorm & SwiGLU
x = torch.randn(4, 16); n = ns['RMSNorm'](16)
check('rmsnorm', torch.allclose(n(x), x / x.pow(2).mean(-1, keepdim=True).add(1e-6).sqrt(), atol=1e-5))
check('swiglu shape', ns['SwiGLU'](16, 40)(x).shape == x.shape)
# softmax & CE
lg = torch.randn(6, 11) * 30; tg = torch.tensor([1, 2, -100, 4, 5, 0])
check('softmax', torch.allclose(ns['softmax'](lg), lg.softmax(-1), atol=1e-6))
check('cross entropy', torch.allclose(ns['cross_entropy'](lg, tg), F.cross_entropy(lg, tg), atol=1e-5))
# LoRA merge equivalence
base = nn.Linear(16, 8); l = ns['LoRALinear'](base, r=4); nn.init.normal_(l.B)
y = l(x); l.merge(); check('lora merge', torch.allclose(y, base(x), atol=1e-5))
# DPO: loss equals -logsigmoid(beta*margin)
pw, pl, rw, rl = torch.tensor([-5.]), torch.tensor([-9.]), torch.tensor([-6.]), torch.tensor([-8.])
loss, acc = ns['dpo_loss'](pw, pl, rw, rl, 0.1)
check('dpo', abs(loss.item() + F.logsigmoid(torch.tensor(0.1 * 2.)).item()) < 1e-6 and acc.item() == 1)
logits = torch.randn(2, 5, 7); labels = torch.randint(0, 7, (2, 5)); mask = torch.ones(2, 5)
manual = sum(logits[0, t].log_softmax(-1)[labels[0, t + 1]] for t in range(4))
check('seq logprob', torch.allclose(ns['seq_logprob'](logits, labels, mask)[0], manual, atol=1e-5))
# GRPO
adv = ns['grpo_advantage'](torch.tensor([1., 0., 0., 1., 1., 1., 1., 0.]), 4)
check('grpo adv zero-mean per group', torch.allclose(adv.view(2, 4).mean(1), torch.zeros(2), atol=1e-6))
lp = torch.randn(8, 6); m8 = torch.ones(8, 6)
l0 = ns['grpo_loss'](lp, lp, lp, adv, m8)
check('grpo loss at ratio=1 equals -mean adv', abs(l0.item() + adv.mean().item()) < 1e-5)
# GAE with lam=1, gamma=1 -> returns = reward-to-go
r = torch.tensor([0., 0., 1.]); v = torch.tensor([.3, .5, .2, 0.])
a, ret = ns['gae'](r, v, 1.0, 1.0)
check('gae', torch.allclose(ret, torch.tensor([1., 1., 1.]), atol=1e-6))
# AdamW vs torch
p1 = torch.randn(5); p2 = p1.clone().requires_grad_(); opt = torch.optim.AdamW([p2], lr=1e-2, weight_decay=0.1)
m_, v_ = torch.zeros(5), torch.zeros(5)
for t in range(1, 6):
    g = torch.randn(5); ns['adamw_step'](p1, g, m_, v_, t, lr=1e-2, wd=0.1)
    p2.grad = g.clone(); opt.step()
check('adamw', torch.allclose(p1, p2.detach(), atol=1e-6))
# top-p / top-k samples only from allowed set
lg = torch.tensor([[5., 4., 0., -1., -2.]])
s = {ns['top_p_sample'](lg, p=0.5).item() for _ in range(200)}
check('top-p', s <= {0} or s <= {0, 1})
probs = lg.softmax(-1)[0]; need = int((probs.cumsum(0) < 0.9).sum()) + 1
s = {ns['top_p_sample'](lg, p=0.9).item() for _ in range(400)}
check('top-p 0.9 nucleus', s <= set(range(need)))
s = {ns['top_k_sample'](lg, k=2).item() for _ in range(200)}
check('top-k', s <= {0, 1})
# greedy generate with toy cached model
class Toy(nn.Module):
    def forward(self, ids, past):
        n = ids.shape[1] + (0 if past is None else past)
        out = torch.full((ids.shape[0], ids.shape[1], 5), -9.); out[..., n % 5] = 0
        return out, n
check('generate', ns['generate'](Toy(), torch.tensor([[1, 2]]), max_new=3).tolist() == [[1, 2, 2, 3, 4]])
# beam search on a tiny LM
table = torch.log_softmax(torch.randn(6, 6), -1)
best = ns['beam_search'](lambda seq: table[seq[-1]], 0, 5, k=6, max_len=3)
check('beam search returns sequence', best[0][0] == 0 and len(best[0]) <= 4)
# LRU
c = ns['LRUCache'](2); c.put(1, 1); c.put(2, 2); c.get(1); c.put(3, 3)
check('lru', c.get(2) == -1 and c.get(1) == 1 and c.get(3) == 3)
# AUC vs brute force
for _ in range(20):
    sc = [random.choice([0.1, .2, .3, .5, .9]) for _ in range(12)]; lb = [random.randint(0, 1) for _ in range(12)]
    if 0 < sum(lb) < 12:
        P = [s for s, y in zip(sc, lb) if y]; N = [s for s, y in zip(sc, lb) if not y]
        bf = sum((p > n) + 0.5 * (p == n) for p in P for n in N) / (len(P) * len(N))
        assert abs(ns['auc'](sc, lb) - bf) < 1e-9
ok.append('auc')
print(len(ok), 'checks passed:', ', '.join(ok))
