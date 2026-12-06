import math

from lib import *  # noqa: F401,F403


def pipeline():
    f = Fig(900, 330, "后训练流程", "基座经过 mid-training、SFT、偏好对齐、推理 RL、安全与风格对齐")
    f.heading("后训练流程：每一段解决一个不同的问题", "实际流程会迭代多轮（Llama 3 做了 6 轮 SFT + DPO），顺序也因团队而异")
    st = [("基座", "会续写", "gray"), ("Mid-training", "补推理/代码底子", "gray"), ("SFT", "学格式、激活能力", "blue"),
          ("偏好对齐", "RM+PPO / DPO\n学“更好”", "accent"), ("推理 RL", "RLVR / GRPO\n可验证任务", "pink"), ("安全与风格", "拒答边界、语气", "green")]
    for i, (n, s, k) in enumerate(st):
        x = 30 + i * 145
        f.box(x, 120, 125, 60, n, kind=k, size=14)
        f.text(x + 62, 212, s, size=12, color=MUTED)
        if i < 5:
            f.arrow(x + 125, 150, x + 145, 150)
    f.brace(30 + 2 * 145, 30 + 5 * 145 + 125, 250, "后训练（数据量通常是预训练的千分之一以下）", color=ACCENT)
    return f


def sft_mask():
    f = Fig(900, 300, "SFT 的 loss mask", "多轮对话拼成一条序列，只有 assistant 段的 token 计算损失")
    f.heading("多轮 SFT：整段对话一起前向，只在 assistant 段算损失", "灰色 token 的标签设为 −100（ignore_index），不贡献梯度")
    toks = [("<|im_start|>system", 0), ("你是助手", 0), ("<|im_end|>", 0), ("<|im_start|>user", 0), ("1+1=?", 0), ("<|im_end|>", 0),
            ("<|im_start|>assistant", 0), ("等于 2", 1), ("<|im_end|>", 1), ("<|im_start|>user", 0), ("再加 3？", 0), ("<|im_end|>", 0),
            ("<|im_start|>assistant", 0), ("等于 5", 1), ("<|im_end|>", 1)]
    x, y = 30, 110
    for s, on in toks:
        w = 14 + 8.2 * len(s) if s.isascii() else 16 + 14 * len(s)
        if x + w > 870:
            x, y = 30, y + 50
        f.box(x, y, w, 34, s, kind="accent" if on else "gray", size=12, weight=500, rx=6, mono=s.isascii())
        x += w + 5
    f.legend(30, 272, [(ACCENT_SOFT, "计算损失：assistant 回答 + 结束符（模型要学会停）")])
    f.legend(480, 272, [(GRAY_SOFT, "不计损失：system、user、角色 token")])
    return f


def loss_avg():
    f = Fig(900, 300, "按样本平均与按 token 平均", "两种损失平均方式下长短样本的权重不同")
    f.heading("损失怎么平均：按 token 还是按样本", "同一 batch 两条样本：A 有 10 个回答 token，B 有 90 个")
    for k, (title, wa, wb, note) in enumerate([("按 token 平均（全 batch token 求均值）", 0.10, 0.90, "长样本主导梯度，每个 token 权重相同"),
                                                ("按样本平均（先样本内均值，再样本间均值）", 0.5, 0.5, "长样本的 token 被稀释")]):
        y = 100 + k * 90
        f.text(40, y, title, size=14, weight=700, anchor="start")
        f.rect(40, y + 12, 600 * wa, 34, fill=BLUE, stroke=WHITE, rx=6, sw=2)
        f.rect(40 + 600 * wa, y + 12, 600 * wb, 34, fill=AMBER, stroke=WHITE, rx=6, sw=2)
        f.text(40 + 300 * wa, y + 34, f"A {wa:.0%}", size=12.5, color=WHITE, weight=700)
        f.text(40 + 600 * wa + 300 * wb, y + 34, f"B {wb:.0%}", size=12.5, color=WHITE, weight=700)
        f.text(660, y + 34, note, size=12, color=MUTED, anchor="start")
    f.text(450, 285, "梯度累积和数据并行时还要注意：各 micro-batch 的 token 数不同，要用全局 token 数做分母", size=12, color=ACCENT)
    return f


def lora():
    f = Fig(900, 340, "LoRA 结构", "冻结的预训练权重 W 旁边并联低秩分支 BA，输出相加，缩放系数 alpha/r")
    f.heading("LoRA：冻结 W，只训练旁路的低秩矩阵 B·A", "h = W x + (α/r)·B A x；A 随机初始化、B 初始化为 0，训练开始时模型不变")
    f.box(40, 160, 70, 50, "x", kind="gray", sub="d")
    f.arrow(110, 175, 190, 130)
    f.arrow(110, 195, 190, 250)
    f.box(190, 90, 260, 80, "W（冻结）", kind="gray", sub="d × d，例如 4096 × 4096")
    f.box(190, 220, 90, 70, "A", kind="accent", sub="r × d · 随机")
    f.arrow(280, 255, 330, 255, label="r 维")
    f.box(330, 220, 120, 70, "B", kind="pink", sub="d × r · 全零")
    f.arrow(450, 130, 540, 175)
    f.arrow(450, 255, 540, 200, label="× α/r", loff=(0, 18))
    f.circle(560, 188, 18, fill=WHITE, stroke=INK, label="+", size=16)
    f.arrow(578, 188, 630, 188)
    f.text(650, 194, "h", size=16, weight=700, anchor="start")
    f.box(680, 100, 190, 180, "", kind="plain")
    f.text(775, 128, "参数量", size=14, weight=700)
    f.text(775, 156, "全参：d² = 16.8M", size=12.5)
    f.text(775, 180, "LoRA r=16：2·d·r = 131K", size=12.5, color=ACCENT, weight=600)
    f.text(775, 204, "约 0.8%", size=12.5, color=ACCENT)
    f.text(775, 236, "推理时可合并：", size=12.5, color=MUTED)
    f.text(775, 258, "W' = W + (α/r)·BA", size=12.5, mono=True)
    return f


def qlora_mem():
    f = Fig(900, 320, "7B 模型不同微调方式的显存", "全参 AdamW、LoRA、QLoRA 的显存估算对比")
    f.heading("7B 模型微调显存（不含激活，粗估）", "全参混合精度 AdamW 每参数 16 字节；LoRA 冻结主干只存 BF16 权重；QLoRA 把主干压到 4 bit")
    rows = [("全参 AdamW", [(14, "BF16 权重", BLUE), (14, "梯度", BLUE), (28, "FP32 主权重", AMBER), (56, "Adam m,v", ACCENT)]),
            ("LoRA（BF16 主干）", [(14, "BF16 权重", BLUE), (1, "", PINK)]),
            ("QLoRA（NF4 主干）", [(3.8, "4bit", GREEN), (1, "", PINK)])]
    for i, (name, parts) in enumerate(rows):
        y = 100 + i * 62
        f.text(200, y + 25, name, size=13.5, weight=700, anchor="end")
        x = 215
        tot = 0
        for v, s, c in parts:
            w = 560 * v / 112
            f.rect(x, y + 5, max(w, 3), 32, fill=c, stroke=WHITE, sw=2, rx=5)
            if w > 60:
                f.text(x + w / 2, y + 26, s, size=12, color=WHITE, weight=700)
            x += w
            tot += v
        f.text(x + 10, y + 26, f"≈ {tot:.0f} GB", size=13, weight=700, anchor="start")
    f.legend(215, 300, [(PINK, "LoRA 参数 + 其优化器状态（几十到几百 MB）")])
    return f


def bt():
    f = Fig(900, 324, "Bradley-Terry 偏好模型", "人类偏好 chosen 的概率等于奖励差的 sigmoid")
    f.heading("Bradley–Terry：P(chosen ≻ rejected) = σ(r_c − r_r)", "奖励模型只学“差多少”，奖励的绝对值和平移无关")
    X, Y, W, H = 90, 85, 420, 180
    f.axes(X, Y, W, H, xlabel="r_c − r_r", ylabel="P(chosen 胜)", xticks=[(X + W / 2, "0")], yticks=[(Y + H / 2, "0.5"), (Y, "1")])
    f.curve(lambda t: 1 / (1 + math.exp(-t)), -6, 6, X, Y, W, H, (-6, 6), (0, 1), color=ACCENT)
    f.box(560, 90, 310, 175, "", kind="plain")
    f.text(715, 120, "损失", size=14, weight=700)
    f.text(715, 152, "L = −log σ(r_θ(x,y_c) − r_θ(x,y_r))", size=12.5, mono=True)
    f.text(715, 186, "差值越大损失越小；", size=12.5, color=MUTED)
    f.text(715, 208, "给所有回答 +c 不改变任何东西", size=12.5, color=MUTED)
    f.text(715, 240, "→ RL 前常对奖励做归一化", size=12.5, color=ACCENT, weight=600)
    return f


def orm_prm():
    f = Fig(900, 340, "ORM 与 PRM", "ORM 只对完整答案打一个分，PRM 对每一步推理打分")
    f.heading("ORM vs PRM：一个分数 vs 每一步一个分数", "PRM 的步骤标签可以人工标注，也可以用 Monte Carlo rollout 估计：从该步继续采样，看最终答对的比例")
    steps = ["设苹果 x 个", "梨比苹果多 3：x+3", "总数 2x+3=15", "x=7（算错）", "答：苹果 7 个"]
    vals = [0.92, 0.88, 0.85, 0.08, 0.05]
    for i, s in enumerate(steps):
        y = 100 + i * 44
        f.box(40, y, 280, 34, s, kind="plain", size=13, weight=500, rx=7)
        c = GREEN if vals[i] > 0.5 else PINK
        f.rect(340, y + 8, 160 * vals[i], 18, fill=c, stroke="none", rx=4)
        f.text(345 + 160 * vals[i] + 4, y + 22, f"{vals[i]:.2f}", size=12, anchor="start", color=c, weight=600)
    f.text(420, 92, "PRM 每步分数", size=12.5, color=MUTED)
    f.box(620, 160, 230, 90, "ORM：0.03", kind="pink", sub="只知道最终错了，不知道错在哪", size=16)
    f.text(735, 290, "PRM 定位到第 4 步出错", size=13, color=GREEN, weight=600)
    f.text(735, 312, "→ 可用于搜索剪枝和细粒度奖励", size=12.5, color=MUTED)
    return f


def overopt():
    f = Fig(900, 330, "奖励过优化", "随着策略偏离初始策略，代理 RM 分数持续上升，真实（gold）奖励先升后降")
    f.heading("奖励过优化（Gao et al. 2022）：代理分在涨，真实质量在跌", "横轴是策略与初始策略的距离 √KL；越往右越是在“钻 RM 的空子”")
    X, Y, W, H = 90, 90, 560, 200
    f.axes(X, Y, W, H, xlabel="√KL(π ‖ π_init)", ylabel="奖励")
    f.curve(lambda t: 0.15 + 0.8 * (1 - math.exp(-2.5 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=PINK, label="代理 RM 分数", lat=0.75)
    f.curve(lambda t: 0.15 + 1.6 * t - 1.6 * t * t, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=GREEN, label="gold 奖励（真实质量）", lat=0.62)
    f.line(X + W * 0.5, Y, X + W * 0.5, Y + H, color=MUTED, dash="4 4")
    f.text(X + W * 0.5, Y + H + 22, "最佳停止点", size=12, color=MUTED)
    f.box(690, 110, 180, 170, "", kind="plain")
    f.text(780, 138, "缓解手段", size=14, weight=700)
    for i, s in enumerate(["KL 惩罚 / 提前停止", "更大、更好的 RM", "RM 集成取保守值", "定期用新样本重训 RM"]):
        f.text(780, 168 + i * 26, s, size=12.5, color=MUTED)
    return f


def ppo_models():
    f = Fig(900, 380, "PPO 训练中的四个模型", "actor 生成回答，reward 打分，reference 计算 KL，critic 估计价值，计算优势后更新 actor 和 critic")
    f.heading("RLHF-PPO 的四个模型", "actor、critic 要训练；reference、reward 冻结只做前向。70B 规模下光权重就要 4 份")
    f.box(40, 160, 120, 60, "prompt x", kind="gray")
    f.arrow(160, 190, 220, 190)
    f.box(220, 150, 160, 80, "Actor π_θ", kind="accent", sub="生成回答 y · 训练")
    f.arrow(380, 190, 450, 110)
    f.arrow(380, 190, 450, 190)
    f.arrow(380, 190, 450, 270)
    f.box(450, 80, 170, 60, "Reward RM", kind="amber", sub="r(x,y) · 冻结")
    f.box(450, 160, 170, 60, "Reference π_ref", kind="gray", sub="逐 token KL · 冻结")
    f.box(450, 240, 170, 60, "Critic V_φ", kind="blue", sub="逐 token 价值 · 训练")
    for y in (110, 190, 270):
        f.arrow(620, y, 690, 190)
    f.box(690, 150, 180, 80, "GAE 优势 Â_t", kind="pink", sub="r_t = −β·KL_t (+ RM 于末尾)")
    f.path_arrow([(780, 230), (780, 330), (300, 330), (300, 232)], color=ACCENT, label="PPO clip 更新 actor", lpos=(540, 322))
    f.path_arrow([(820, 230), (820, 355), (535, 355), (535, 302)], color=BLUE, label="价值损失更新 critic", lpos=(680, 372))
    return f


def ppo_clip():
    f = Fig(900, 320, "PPO clip 目标", "目标作为概率比 r 的函数，优势为正时 r 超过 1+ε 后不再增加，优势为负时 r 低于 1-ε 后不再增加")
    f.heading("PPO clip：min(r·A, clip(r, 1−ε, 1+ε)·A)", "比率 r = π_θ / π_old；在“有利方向”上走出 ±ε 之后梯度变为 0")
    for k, (title, A, c) in enumerate([("优势 A > 0", 1, GREEN), ("优势 A < 0", -1, PINK)]):
        X, Y, W, H = 70 + k * 430, 100, 340, 170
        f.text(X + W / 2, 92, title, size=14, weight=700, color=c)
        f.axes(X, Y, W, H, xlabel="r", xticks=[(X + W * (0.8 / 2), "1−ε"), (X + W * 0.5, "1"), (X + W * (1.2 / 2), "1+ε")])
        eps = 0.2
        def obj(r):
            return min(r * A, max(min(r, 1 + eps), 1 - eps) * A)
        f.curve(obj, 0.05, 1.95, X, Y, W, H, (0, 2), (-2, 1.6) if A > 0 else (-2.1, 0.2), color=c)
        f.curve(lambda r: r * A, 0.05, 1.95, X, Y, W, H, (0, 2), (-2, 1.6) if A > 0 else (-2.1, 0.2), color=MUTED, dash="5 4", sw=1.4)
    f.text(450, 312, "虚线 = 不裁剪的 r·A；实线 = PPO 目标。好动作最多放大到 1+ε 倍，坏动作最多压到 1−ε 倍", size=12, color=MUTED)
    return f


def token_reward():
    f = Fig(900, 280, "LLM 中逐 token 的奖励", "每个 token 的奖励是负的 KL 惩罚，最后一个 token 额外加上 RM 分数")
    f.heading("LLM 的 MDP：动作 = token，奖励几乎全在最后", "r_t = −β·log(π_θ/π_ref)，最后一个 token 再加上 RM 分数；GAE 把末尾奖励传回前面每一步")
    toks = ["我", "觉得", "答案", "是", "42", "<eos>"]
    kls = [0.02, 0.05, 0.01, 0.03, 0.08, 0.01]
    for i, t in enumerate(toks):
        x = 40 + i * 115
        f.box(x, 110, 100, 36, t, kind="accent", size=13)
        h = 300 * kls[i]
        f.rect(x + 30, 170, 40, h, fill=PINK, stroke="none", rx=3)
        f.text(x + 50, 170 + h + 16, f"−β·{kls[i]:.2f}", size=11.5, color=PINK)
    f.rect(60 + 5 * 130 + 30, 130 - 0, 40, 0, fill=GREEN, stroke="none")
    f.box(40 + 5 * 115 + 120, 105, 100, 46, "+RM 0.83", kind="green", size=13)
    f.arrow(40 + 5 * 115 + 100, 128, 40 + 5 * 115 + 120, 128, color=GREEN)
    return f


def dpo_flow():
    f = Fig(900, 300, "DPO 推导链", "从带 KL 约束的奖励最大化出发，得到闭式最优策略，反解奖励，代入 BT 模型，配分函数抵消")
    f.heading("DPO 推导：四步把 RL 变成分类", "关键：最优策略与奖励一一对应，配分函数 Z(x) 在成对差值中消掉")
    steps = [("① 目标", "max E[r] − β·KL(π‖π_ref)"), ("② 闭式解", "π* ∝ π_ref·exp(r/β)"),
             ("③ 反解奖励", "r = β·log(π*/π_ref) + β·log Z(x)"), ("④ 代入 BT", "σ(β·Δlog-ratio)，Z 抵消")]
    for i, (a, b) in enumerate(steps):
        x = 30 + i * 215
        f.box(x, 110, 195, 100, "", kind=["gray", "blue", "accent", "green"][i])
        f.text(x + 97, 140, a, size=14, weight=700)
        f.text(x + 97, 175, b, size=11.5, mono=True)
        if i < 3:
            f.arrow(x + 195, 160, x + 215, 160)
    f.text(450, 260, "L_DPO = −log σ( β·log(π_θ(y_w)/π_ref(y_w)) − β·log(π_θ(y_l)/π_ref(y_l)) )", size=14, mono=True, color=INK)
    return f


def dpo_displacement():
    f = Fig(900, 344, "DPO 训练中 chosen 和 rejected 的对数概率", "margin 一直增大，但 chosen 的对数概率也在下降")
    f.heading("likelihood displacement：margin 在涨，chosen 概率却在跌", "DPO 只约束两者之差；chosen 与 rejected 相似时，两个一起往下走更“省力”")
    X, Y, W, H = 90, 90, 560, 200
    f.axes(X, Y, W, H, xlabel="训练步数", ylabel="log π(y)")
    f.curve(lambda t: 0.75 - 0.25 * t, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=GREEN, label="chosen", lat=0.85)
    f.curve(lambda t: 0.72 - 0.6 * t, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=PINK, label="rejected", lat=0.85)
    f.brace(X + W + 8, X + W + 8, Y + H * 0.5, None)
    f.box(690, 110, 180, 170, "", kind="plain")
    f.text(780, 138, "对策", size=14, weight=700)
    for i, s in enumerate(["加 NLL 项（RPO）", "调大 β", "on-policy 偏好对", "DPOP：惩罚 chosen", "概率低于参考"]):
        f.text(780, 168 + i * 24, s, size=12.5, color=MUTED)
    return f


def grpo():
    f = Fig(900, 360, "GRPO 组内归一化优势", "同一 prompt 采样 G 个回答，按组内均值和标准差归一化奖励作为每个回答所有 token 的优势")
    f.heading("GRPO：用同一题的一组回答互相当基线", "Â_i = (r_i − mean(r)) / std(r)，回答 i 的每个 token 共享这个优势；不需要 critic")
    f.box(40, 160, 110, 60, "prompt", kind="gray", sub="一道数学题")
    rs = [1, 0, 1, 0, 0, 1, 0, 0]
    m = sum(rs) / len(rs)
    sd = (sum((r - m) ** 2 for r in rs) / len(rs)) ** 0.5
    for i, r in enumerate(rs):
        y = 85 + i * 32
        f.arrow(150, 190, 220, y + 13, color=LINE, sw=1.2)
        f.box(220, y, 160, 26, f"回答 {i + 1}", kind="plain", size=12, weight=500, rx=5)
        f.box(400, y, 60, 26, "✓ 1" if r else "✗ 0", kind="green" if r else "pink", size=12, rx=5)
        a = (r - m) / sd
        w = 70 * abs(a)
        x0 = 620
        f.rect(x0 if a > 0 else x0 - w, y + 4, w, 18, fill=GREEN if a > 0 else PINK, stroke="none", rx=3)
        f.text(x0 + (w + 8 if a > 0 else -w - 8), y + 18, f"{a:+.2f}", size=11.5, anchor="start" if a > 0 else "end", color=INK)
    f.line(620, 80, 620, 345, color=MUTED)
    f.text(620, 78, "优势 Â", size=12.5, color=MUTED)
    f.text(430, 352, f"组均值 {m:.3f}，标准差 {sd:.3f}", size=12, color=MUTED)
    f.note(700, 280, 180, 56, "全对或全错 → std=0\n优势全为 0，无梯度", kind="amber", size=12)
    return f


def clip_higher():
    f = Fig(900, 300, "DAPO clip-higher", "把 clip 上界从 1+0.2 放宽到 1+0.28，低概率 token 的概率能够被更多提升")
    f.heading("DAPO 的 clip-higher：上界放宽到 1+0.28，下界保持 1−0.2", "低概率的“探索性” token 被采到且优势为正时，标准 clip 只允许它从 0.01 涨到 0.012")
    X, W = 80, 740
    f.line(X, 150, X + W, 150, color=LINE, sw=3)
    def px(r):
        return X + (r - 0.6) / 0.9 * W
    for r, s in [(0.8, "0.8"), (1.0, "1.0"), (1.2, "1.2"), (1.28, "1.28")]:
        f.line(px(r), 140, px(r), 160, color=MUTED)
        f.text(px(r), 182, s, size=12.5, color=MUTED)
    f.rect(px(0.8), 120, px(1.2) - px(0.8), 22, fill=BLUE_SOFT, stroke=BLUE, rx=4)
    f.text((px(0.8) + px(1.2)) / 2, 115, "PPO / GRPO：[1−ε, 1+ε]", size=12.5, color=BLUE)
    f.rect(px(0.8), 200, px(1.28) - px(0.8), 22, fill=PINK_SOFT, stroke=PINK, rx=4)
    f.text((px(0.8) + px(1.28)) / 2, 245, "DAPO：[1−ε_low, 1+ε_high]，ε_high = 0.28", size=12.5, color=PINK)
    f.text(450, 285, "效果：维持熵、避免熵坍缩；下界不放宽，否则会把低概率 token 压到 0", size=12.5, color=MUTED)
    return f


def r1_pipeline():
    f = Fig(900, 360, "DeepSeek-R1 训练流程", "R1-Zero 纯 RL；R1 先冷启动 SFT，再推理 RL，再拒绝采样加 SFT，最后全场景 RL，并蒸馏到小模型")
    f.heading("DeepSeek-R1 的两条路线", "R1-Zero 证明纯 RL 能涌现长推理；R1 用四个阶段解决可读性和通用能力")
    f.box(40, 95, 140, 50, "V3-Base", kind="gray")
    f.arrow(180, 120, 260, 120)
    f.box(260, 95, 200, 50, "纯 RL（GRPO）", kind="pink", sub="准确率 + 格式奖励")
    f.arrow(460, 120, 540, 120)
    f.box(540, 95, 170, 50, "R1-Zero", kind="pink", sub="会推理、可读性差")
    st = [("冷启动 SFT", "数千条长 CoT", "blue"), ("推理 RL", "+ 语言一致性奖励", "pink"), ("拒绝采样 + SFT", "60 万推理 + 20 万通用", "blue"), ("全场景 RL", "推理规则奖励 + 偏好 RM", "accent")]
    f.box(40, 205, 120, 50, "V3-Base", kind="gray")
    for i, (a, b, k) in enumerate(st):
        x = 180 + i * 170
        f.arrow(x - 20, 230, x, 230)
        f.box(x, 200, 150, 60, a, kind=k, sub=b, size=13.5)
    f.arrow(860, 260, 860, 290)
    f.text(820, 312, "DeepSeek-R1", size=14, weight=700)
    f.path_arrow([(520, 260), (520, 310), (330, 310)], color=GREEN)
    f.text(220, 315, "80 万条样本 SFT 蒸馏 → Qwen/Llama 小模型", size=12.5, color=GREEN, weight=600)
    return f


def length_growth():
    f = Fig(900, 320, "推理 RL 中回答长度与准确率", "训练过程中平均回答长度和准确率同时上升")
    f.heading("R1-Zero 现象：回答越来越长，准确率一起上涨", "模型自己学会了反思、验证、换思路（“aha moment”）；长度不是被直接奖励的")
    X, Y, W, H = 90, 90, 620, 190
    f.axes(X, Y, W, H, xlabel="RL 步数")
    f.curve(lambda t: 0.1 + 0.75 * t ** 0.9 + 0.03 * math.sin(t * 40), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=AMBER, label="平均回答长度", lat=0.55)
    f.curve(lambda t: 0.15 + 0.55 * (1 - math.exp(-3 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=ACCENT, label="AIME 准确率", lat=0.2)
    f.box(740, 110, 140, 130, "", kind="plain")
    f.text(810, 138, "要警惕", size=13.5, weight=700)
    f.text(810, 164, "熵坍缩", size=12.5, color=PINK)
    f.text(810, 188, "语言混杂", size=12.5, color=PINK)
    f.text(810, 212, "无效的长", size=12.5, color=PINK)
    return f


def passk():
    f = Fig(900, 320, "RL 前后的 pass@k 曲线", "RL 模型在小 k 时更好，但 k 很大时基座模型的 pass@k 反超")
    f.heading("RL 有没有扩展能力边界：看大 k 的 pass@k", "Yue et al. 2025：k 小时 RL 模型更好；k 很大时基座反超 → RL 主要在提高采样效率")
    X, Y, W, H = 90, 90, 600, 190
    f.axes(X, Y, W, H, xlabel="k（对数刻度）", ylabel="pass@k", xticks=[(X + W * i / 4, s) for i, s in enumerate(["1", "4", "16", "64", "256"])])
    f.curve(lambda t: 0.35 + 0.53 * (1 - math.exp(-2.2 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=PINK, label="RL 后", lat=0.12)
    f.curve(lambda t: 0.2 + 0.75 * (1 - math.exp(-2.6 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=BLUE, label="基座", lat=0.9)
    f.box(720, 110, 160, 150, "", kind="plain")
    f.text(800, 138, "争论仍在继续", size=13.5, weight=700)
    f.text(800, 166, "更长的 RL、", size=12.5, color=MUTED)
    f.text(800, 188, "更多样的题、", size=12.5, color=MUTED)
    f.text(800, 210, "保持熵的方法", size=12.5, color=MUTED)
    f.text(800, 232, "可能改变结论", size=12.5, color=MUTED)
    return f


def kl_modes():
    f = Fig(900, 320, "前向 KL 与反向 KL", "教师分布双峰，单峰学生在前向 KL 下覆盖两个峰，在反向 KL 下只拟合一个峰")
    f.heading("前向 KL 覆盖所有模式，反向 KL 只追一个模式", "教师（灰）是双峰分布，学生（彩色）只有一个峰的容量")
    def teacher(t):
        return 0.9 * math.exp(-((t - 0.3) / 0.07) ** 2) + 0.7 * math.exp(-((t - 0.72) / 0.08) ** 2)
    for k, (title, mu, sd, c, note) in enumerate([("前向 KL(p_T‖p_S)：mode covering", 0.5, 0.22, BLUE, "概率摊到两峰之间“不该去的地方”"),
                                                  ("反向 KL(p_S‖p_T)：mode seeking", 0.3, 0.075, PINK, "只抓住一个峰，精确但少了多样性")]):
        X, Y, W, H = 60 + k * 430, 110, 360, 150
        f.text(X + W / 2, 98, title, size=13.5, weight=700, color=c)
        f.axes(X, Y, W, H)
        f.curve(teacher, 0, 1, X, Y, W, H, (0, 1), (0, 1), color="#a6abb5", sw=2.2, n=200)
        amp = 0.42 if k == 0 else 0.92
        f.curve(lambda t, mu=mu, sd=sd, amp=amp: amp * math.exp(-((t - mu) / sd) ** 2), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=c, n=200)
        f.text(X + W / 2, Y + H + 26, note, size=12.5, color=MUTED)
    return f


def onpolicy_distill():
    f = Fig(900, 330, "离线蒸馏与 on-policy 蒸馏", "离线蒸馏在教师生成的序列上训练学生；on-policy 蒸馏由学生采样，教师对学生的每个 token 打分")
    f.heading("离线蒸馏 vs on-policy 蒸馏：谁来生成训练序列", "on-policy 时学生在自己会走到的前缀上被纠正，消除 exposure bias")
    for k, (title, gen, c) in enumerate([("离线（序列级 / logits 级）", "教师生成 y ~ p_T", BLUE), ("On-policy（GKD / MiniLLM）", "学生生成 y ~ p_S", PINK)]):
        x0 = 40 + k * 430
        f.text(x0 + 190, 100, title, size=14, weight=700, color=c)
        f.box(x0, 120, 380, 46, gen, kind="blue" if k == 0 else "pink", size=13.5)
        f.arrow(x0 + 190, 166, x0 + 190, 196)
        f.box(x0, 196, 380, 46, "教师在每个位置给出 p_T(·|前缀)" if k else "学生拟合教师 token / 分布", kind="plain", size=13)
        f.arrow(x0 + 190, 242, x0 + 190, 272)
        f.box(x0, 272, 380, 40, "学生最小化 KL(p_S‖p_T)，相当于稠密奖励 RL" if k else "推理时走到自己的前缀 → 误差累积", kind="green" if k else "amber", size=12.5)
    return f


def agentic_traj():
    f = Fig(900, 330, "Agentic RL 轨迹与损失 mask", "多轮轨迹中模型输出计算损失，工具返回和环境 token 不计损失也不计 KL")
    f.heading("一条 agent 轨迹：只在模型自己写的 token 上算损失", "工具返回是环境给的，不是策略的动作；对它们算损失等于让模型去“预测环境”")
    segs = [("任务描述", "gray", 120), ("思考 + 调用 search()", "accent", 170), ("搜索结果（几千 token）", "amber", 200),
            ("思考 + 调用 run_tests()", "accent", 180), ("测试输出", "amber", 110), ("最终答案", "accent", 100)]
    x = 20
    for s, k, w in segs:
        f.box(x, 120, w - 6, 50, s, kind=k, size=12.5, weight=500)
        x += w
    f.legend(40, 215, [(ACCENT_SOFT, "策略输出：计算 loss 和 KL，承接优势"), (AMBER_SOFT, "环境 / 工具返回：mask 掉"), (GRAY_SOFT, "prompt：mask 掉")])
    f.box(560, 200, 320, 100, "", kind="green")
    f.text(720, 226, "结果奖励：测试全过 = 1", size=13.5, weight=700)
    f.text(720, 252, "轨迹级优势广播到所有 assistant 段", size=12.5)
    f.text(720, 276, "或用轮级价值做信用分配", size=12.5, color=MUTED)
    return f


def async_rollout():
    f = Fig(900, 360, "同步与异步 rollout 时间线", "同步模式下长尾样本让 GPU 空等；异步模式下生成和训练流水线重叠")
    f.heading("同步 vs 异步 rollout：长尾决定了同步的效率", "同步：等最长的那条生成完才训练；异步：生成持续进行，训练用略旧的策略产生的样本")
    f.text(40, 110, "同步", size=14, weight=700, anchor="start")
    lens = [0.5, 0.35, 0.9, 0.42, 0.3, 0.6]
    for i, L in enumerate(lens):
        y = 120 + i * 14
        f.rect(100, y, 300 * L, 11, fill=ACCENT, stroke="none", rx=2)
        f.rect(100 + 300 * L, y, 300 * (0.9 - L), 11, fill=GRAY_SOFT, stroke="none", rx=2)
    f.rect(375, 120, 120, 81, fill=GREEN, stroke="none", rx=4)
    f.text(435, 166, "训练", size=13, color=WHITE, weight=700)
    f.text(250, 218, "灰色 = GPU 在等最长的样本", size=12, color=MUTED)
    f.text(40, 262, "异步", size=14, weight=700, anchor="start")
    for b in range(3):
        f.rect(100 + b * 200, 250, 190, 36, fill=ACCENT, stroke="none", rx=4)
        f.text(195 + b * 200, 273, f"生成批 {b + 1}（策略 v{b}）", size=12, color=WHITE)
        f.rect(300 + b * 200, 296, 180, 30, fill=GREEN, stroke="none", rx=4)
        f.text(390 + b * 200, 316, f"训练批 {b + 1} → v{b + 1}", size=12, color=WHITE)
    f.text(450, 350, "代价：样本来自旧策略（陈旧度 1 步）→ 需要重要性采样修正或限制陈旧度", size=12, color=PINK)
    return f


def colocate():
    f = Fig(900, 300, "共置与分离部署", "共置模式下训练和推理在同一组 GPU 上分时切换；分离模式下两组 GPU 各司其职并同步权重")
    f.heading("colocate vs 分离：同一组卡分时切换，还是两组卡各干各的", "verl 默认共置；大规模异步训练常用分离部署")
    f.box(40, 100, 380, 170, "", kind="plain")
    f.text(230, 128, "共置（colocate）", size=14.5, weight=700)
    for i in range(4):
        f.box(60 + i * 88, 145, 78, 40, f"GPU{i}", kind="gray", size=12)
    f.box(60, 200, 160, 34, "生成（vLLM）", kind="accent", size=12.5)
    f.arrow(222, 217, 248, 217)
    f.box(250, 200, 150, 34, "训练（FSDP）", kind="green", size=12.5)
    f.text(230, 258, "切换时卸载 KV cache / 优化器状态，权重原地重分片", size=11.5, color=MUTED)
    f.box(480, 100, 390, 170, "", kind="plain")
    f.text(675, 128, "分离（disaggregated）", size=14.5, weight=700)
    for i in range(2):
        f.box(500 + i * 88, 145, 78, 40, f"推理{i}", kind="accent", size=12)
    for i in range(2):
        f.box(700 + i * 85, 145, 75, 40, f"训练{i}", kind="green", size=12)
    f.arrow(780, 190, 580, 190, color=PINK, label="权重同步（NCCL）", loff=(0, 22))
    f.text(675, 240, "可流水线并行、天然适合异步；", size=11.5, color=MUTED)
    f.text(675, 258, "需要平衡两边的资源，否则一边空等", size=11.5, color=MUTED)
    return f


def helpful_harmless():
    f = Fig(900, 300, "有用性与无害性的权衡", "拒答越多不安全回答越少，但对正常请求的过度拒答增加")
    f.heading("helpful vs harmless：拒答阈值的权衡", "安全评测要同时报两个数：有害请求的拒答率、无害但“看似敏感”请求的过度拒答率（XSTest 等）")
    X, Y, W, H = 90, 90, 560, 170
    f.axes(X, Y, W, H, xlabel="拒答倾向（越右越保守）")
    f.curve(lambda t: 0.9 * math.exp(-3.2 * t) + 0.05, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=PINK, label="有害请求被回答的比例", lat=0.12)
    f.curve(lambda t: 0.05 + 0.85 * t ** 2.4, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=AMBER, label="正常请求被拒的比例", lat=0.62)
    f.rect(X + W * 0.35, Y, W * 0.2, H, fill=GREEN_SOFT, stroke="none", rx=4, opacity=0.7)
    f.text(X + W * 0.45, Y + 16, "目标区间", size=12.5, color=GREEN, weight=600)
    f.box(690, 110, 180, 130, "", kind="plain")
    f.text(780, 138, "把曲线整体下移", size=13, weight=700)
    f.text(780, 166, "“看似敏感但应答”", size=12, color=MUTED)
    f.text(780, 188, "的样本 + 安全回答", size=12, color=MUTED)
    f.text(780, 210, "风格而非一刀切拒答", size=12, color=MUTED)
    return f


def entropy_collapse():
    f = Fig(900, 300, "熵坍缩", "策略熵快速下降，训练奖励继续上升，但 pass@k 停滞")
    f.heading("熵坍缩：奖励还在涨，探索已经停了", "熵掉得太快 → 组内回答趋同 → 优势为 0 的组变多 → pass@k 不再提升")
    X, Y, W, H = 90, 90, 600, 170
    f.axes(X, Y, W, H, xlabel="RL 步数")
    f.curve(lambda t: 0.9 * math.exp(-5 * t) + 0.04, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=PINK, label="策略熵", lat=0.08)
    f.curve(lambda t: 0.3 + 0.5 * (1 - math.exp(-4 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=ACCENT, label="训练奖励", lat=0.8)
    f.curve(lambda t: 0.55 + 0.12 * (1 - math.exp(-8 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=GREEN, label="pass@16", lat=0.6, dash="5 4")
    f.box(720, 100, 160, 150, "", kind="plain")
    f.text(800, 126, "处理", size=13.5, weight=700)
    for i, s in enumerate(["clip-higher", "熵正则", "提高采样温度", "只更新高熵 token"]):
        f.text(800, 154 + i * 23, s, size=12.5, color=MUTED)
    return f


def lora_vs_full():
    f = Fig(900, 304, "LoRA 与全参微调对比", "LoRA 学得少也忘得少")
    f.heading("LoRA vs 全参：“学得少，忘得少”", "Biderman et al. 2024：在代码、数学的持续预训练/大规模指令微调上，LoRA 明显落后全参，但对原有能力的遗忘也更小")
    X, Y, W, H = 120, 90, 480, 170
    f.axes(X, Y, W, H, xlabel="源领域遗忘（越右越多）", ylabel="目标领域提升")
    pts = [("全参", 0.78, 0.85, ACCENT), ("LoRA r=256", 0.48, 0.62, PINK), ("LoRA r=16", 0.25, 0.42, PINK)]
    for name, x, y, c in pts:
        px, py = X + W * x, Y + H - H * y
        f.circle(px, py, 8, fill=c, stroke=c)
        f.text(px + 14, py + 5, name, size=12.5, anchor="start", weight=600)
    f.box(650, 100, 220, 150, "", kind="plain")
    f.text(760, 128, "怎么选", size=13.5, weight=700)
    f.text(760, 156, "注入大量新知识 → 全参", size=12.5)
    f.text(760, 180, "格式 / 风格适配 → LoRA", size=12.5)
    f.text(760, 204, "显存有限 → QLoRA", size=12.5)
    f.text(760, 228, "多租户 → 多 LoRA 服务", size=12.5)
    return f


def agent_env():
    f = Fig(900, 340, "Agentic RL 的三类环境", "代码沙箱、搜索、模拟用户三类环境的构成、奖励来源和主要风险")
    f.heading("Agentic RL 的环境：奖励从哪来，坑在哪里", "环境越真实越贵；环境越便宜，训练与部署的差距越大")
    cols = [("代码沙箱", "blue", ["仓库 + 依赖的容器镜像", "工具：shell、编辑、测试", "奖励：隐藏测试是否通过"], "风险：改测试、读 git 历史"),
            ("搜索 / 浏览器", "green", ["本地语料 + 检索器", "或真实搜索 + 结果缓存", "奖励：答案是否正确"], "风险：真实 API 随机、贵、限流"),
            ("模拟用户", "amber", ["LLM 扮演用户（隐藏目标）", "工具：业务 API / 数据库", "奖励：最终状态是否达成"], "风险：对模拟器过拟合")]
    for i, (t, k, lines, risk) in enumerate(cols):
        x = 40 + i * 285
        f.box(x, 90, 255, 44, t, kind=k, size=15)
        f.box(x, 142, 255, 112, "", kind="plain")
        for j, ln in enumerate(lines):
            f.text(x + 127, 170 + j * 28, ln, size=12.5)
        f.note(x, 266, 255, 34, risk, kind="pink", size=12)
    f.text(450, 326, "共同要求：环境错误（超时、容器崩溃）与模型错误分开，前者不参与训练", size=12.5, color=ACCENT, weight=600)
    return f


def judge_bias():
    f = Fig(900, 300, "LLM-as-a-Judge 的位置偏差与交换评测", "同一对回答交换顺序各判一次，两次结论一致才计胜负，否则记平局")
    f.heading("位置偏差：交换顺序各判一次", "judge 倾向于偏好某个位置；两次结果一致才算数，不一致记为平局（或取两次概率的平均）")
    for r, (order, verdict, k) in enumerate([("① A 在前，B 在后", "judge：A 更好", "green"), ("② B 在前，A 在后", "judge：B 更好", "pink")]):
        y = 100 + r * 70
        f.box(40, y, 220, 48, order, kind="gray", size=13)
        f.arrow(260, y + 24, 320, y + 24)
        f.box(320, y, 180, 48, "Judge 模型", kind="ink", size=13)
        f.arrow(500, y + 24, 560, y + 24)
        f.box(560, y, 150, 48, verdict, kind=k, size=13)
    f.box(740, 120, 140, 78, "两次矛盾", kind="amber", sub="→ 记为平局", size=14)
    f.arrow(710, 124, 740, 150, sw=1.3)
    f.arrow(710, 194, 740, 170, sw=1.3)
    f.text(450, 270, "其他偏差：长度（越长越好）、格式（Markdown 加分）、自我偏好（偏好同家族模型）", size=12.5, color=MUTED)
    return f


def debug_flow():
    f = Fig(900, 340, "RL 训练 reward 不涨的排查流程", "先查奖励函数，再查有效样本比例，再查策略是否在动，最后查训推一致性")
    f.heading("reward 不涨：按这个顺序排查", "先数据和奖励，后训练动态，最后才调超参")
    steps = [("① 奖励对不对？", "抽 50 条人工核对；统计抽取失败率", "修判分 / 格式先 SFT"),
             ("② 有没有梯度？", "全对组 + 全错组的比例", "按通过率筛题、动态采样"),
             ("③ 策略在动吗？", "KL、clip 比例、熵是否≈0", "调大学习率、降 KL 系数"),
             ("④ 训推一致吗？", "vLLM 与训练引擎 logprob 差", "截断 IS、统一精度、查权重同步")]
    for i, (q, check, fix) in enumerate(steps):
        y = 86 + i * 62
        f.box(40, y, 190, 48, q, kind="accent", size=14)
        f.arrow(230, y + 24, 270, y + 24)
        f.box(270, y, 300, 48, check, kind="plain", size=12.5, weight=500)
        f.arrow(570, y + 24, 610, y + 24, label="异常", lsize=11.5)
        f.box(610, y, 260, 48, fix, kind="green", size=12.5, weight=500)
    return f


FIGS = {
    "pipeline": pipeline,
    "sft-mask": sft_mask,
    "loss-avg": loss_avg,
    "lora": lora,
    "qlora-mem": qlora_mem,
    "lora-vs-full": lora_vs_full,
    "bt": bt,
    "orm-prm": orm_prm,
    "overopt": overopt,
    "ppo-models": ppo_models,
    "ppo-clip": ppo_clip,
    "token-reward": token_reward,
    "dpo-flow": dpo_flow,
    "dpo-displacement": dpo_displacement,
    "grpo": grpo,
    "clip-higher": clip_higher,
    "r1-pipeline": r1_pipeline,
    "length-growth": length_growth,
    "passk": passk,
    "kl-modes": kl_modes,
    "onpolicy-distill": onpolicy_distill,
    "agentic-traj": agentic_traj,
    "async-rollout": async_rollout,
    "colocate": colocate,
    "helpful-harmless": helpful_harmless,
    "entropy-collapse": entropy_collapse,
    "agent-env": agent_env,
    "judge-bias": judge_bias,
    "debug-flow": debug_flow,
}
