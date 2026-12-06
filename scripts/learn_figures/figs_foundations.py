import math

from lib import *  # noqa: F401,F403


def arch_families():
    f = Fig(900, 360, "三种 Transformer 架构的注意力 mask", "Encoder-only 全可见，Decoder-only 下三角，Prefix LM 前缀块全可见、生成部分下三角")
    f.heading("三种架构，本质是三种注意力 mask", "行 = 当前 token（query），列 = 能看到的 token（key）；着色格表示可见")
    n, c, g = 7, 26, 3
    specs = [
        ("Encoder-only（BERT）", lambda i, j: True, "双向：每个 token 看全句"),
        ("Decoder-only（GPT）", lambda i, j: j <= i, "因果：只能看自己和左边"),
        ("Prefix LM（GLM / UniLM）", lambda i, j: j < 3 or j <= i, "前 3 个是前缀，内部双向"),
    ]
    for k, (name, vis, cap) in enumerate(specs):
        x0 = 50 + k * 290
        f.text(x0 + 100, 100, name, size=15, weight=700)
        color = [ACCENT, PINK, GREEN][k]
        soft = [ACCENT_SOFT, PINK_SOFT, GREEN_SOFT][k]
        f.grid(x0, 118, n, n, c, lambda i, j, v=vis, cc=color: cc if v(i, j) else GRAY_SOFT, gap=g)
        if k == 2:
            f.rect(x0 - 3, 115, 3 * (c + g) + 3, n * (c + g) + 3, fill="none", stroke=GREEN, rx=4, dash="4 3")
        f.text(x0 + 100, 345, cap, size=13, color=MUTED)
    return f


def block_flow():
    f = Fig(900, 420, "Pre-Norm decoder block 的数据流", "残差主干从下到上，每个子层读取主干、写回增量")
    f.heading("一个 decoder block：主干是一条残差流", "每个子层先 Norm 再计算，结果加回主干；主干本身不被改写")
    X = 450
    f.rect(X - 8, 80, 16, 320, fill=ACCENT_SOFT, stroke="none", rx=8)
    f.text(X, 410, "残差流 x", size=12.5, color=ACCENT)
    f.arrow(X, 395, X, 85, color=ACCENT, sw=2.5)
    for k, (y, name, kind) in enumerate([(300, "Attention", "blue"), (160, "FFN（SwiGLU）", "amber")]):
        f.box(X + 80, y - 20, 110, 40, "RMSNorm", kind="gray", size=13.5)
        f.box(X + 230, y - 25, 170, 50, name, kind=kind)
        f.arrow(X + 8, y + 40, X + 80, y + 10, color=MUTED, label="读")
        f.arrow(X + 190, y, X + 230, y)
        f.path_arrow([(X + 315, y - 25), (X + 315, y - 60), (X + 14, y - 60)], color=MUTED)
        f.circle(X, y - 60, 12, fill=WHITE, stroke=ACCENT, label="+", size=16, color=ACCENT)
        f.text(X + 160, y - 68, "写回增量", size=12.5, color=MUTED)
    f.box(60, 90, 280, 120, "", kind="plain")
    f.text(200, 120, "x ← x + Attn(Norm(x))", size=15, mono=True)
    f.text(200, 150, "x ← x + FFN(Norm(x))", size=15, mono=True)
    f.text(200, 188, "重复 L 层，最后 Final Norm → LM Head", size=12.5, color=MUTED)
    f.box(60, 250, 280, 110, "", kind="green")
    f.text(200, 285, "为什么叫“流”", size=14, weight=700)
    f.text(200, 312, "每层只做加法，信息一直沿主干流动；", size=12.5)
    f.text(200, 334, "梯度也能从顶层无衰减地流回底层", size=12.5)
    return f


def param_split():
    f = Fig(900, 330, "7B 模型参数分布", "以 Llama-2-7B 为例：FFN 约 64%，注意力约 32%，embedding 与 LM head 约 4%")
    f.heading("Llama-2-7B 的参数都在哪儿", "d=4096，L=32，d_ff=11008，V=32000，MHA，不共享 embedding")
    att = 4 * 4096 ** 2 * 32
    ffn = 3 * 4096 * 11008 * 32
    emb = 2 * 32000 * 4096
    tot = att + ffn + emb
    x, y, w, h = 60, 110, 780, 54
    parts = [("FFN", ffn, AMBER), ("Attention", att, BLUE), ("Emb+Head", emb, PINK)]
    cx = x
    for name, v, c in parts:
        ww = w * v / tot
        f.rect(cx, y, ww, h, fill=c, stroke=WHITE, rx=6, sw=2)
        if ww > 70:
            f.text(cx + ww / 2, y + 33, f"{name} {v / 1e9:.2f}B（{v / tot:.0%}）", size=14, color=WHITE, weight=700)
        cx += ww
    f.text(x + w - 30, y + 90, f"Emb+Head {emb / 1e9:.2f}B（{emb / tot:.0%}）", size=12.5, color=PINK, anchor="end")
    f.text(x, y + 130, f"合计 {tot / 1e9:.2f}B（另有少量 Norm 参数）。经验式：12·L·d² = {12 * 32 * 4096 ** 2 / 1e9:.2f}B，再加词表 2·V·d。",
           size=13.5, anchor="start")
    f.text(x, y + 160, "每层 Attention 4d² = 67M；每层 SwiGLU 3·d·d_ff = 135M，约是注意力的两倍。", size=13.5, anchor="start", color=MUTED)
    f.text(x, y + 190, "所以压 FFN（MoE、剪枝）省参数，压注意力（GQA、MLA）主要是省 KV cache。", size=13.5, anchor="start", color=MUTED)
    return f


def sdpa():
    f = Fig(900, 380, "缩放点积注意力的计算流程", "Q 与 K 转置相乘得到 n×n 分数，缩放、加 mask、按行 softmax，再乘 V")
    f.heading("Scaled Dot-Product Attention：一张表看懂形状", "n = 序列长度，d_k = 每头维度；每一行是一个 query 在给所有 key 打分")
    f.box(40, 120, 70, 140, "Q", kind="blue", sub="n×d_k")
    f.box(150, 150, 140, 70, "Kᵀ", kind="blue", sub="d_k×n")
    f.text(130, 196, "×", size=20)
    f.arrow(300, 190, 340, 190)
    f.text(380, 108, "S = QKᵀ/√d_k + M", size=13.5, mono=True)
    def sc(i, j):
        if j > i:
            return GRAY_SOFT
        v = [0.9, 0.5, 0.3, 0.7, 0.4, 0.6][(i * 3 + j) % 6]
        return f"rgba(102,87,200,{v})"
    f.grid(350, 122, 6, 6, 20, sc, gap=3)
    f.text(419, 285, "n×n 分数（因果 mask）", size=12.5, color=MUTED)
    f.arrow(500, 190, 545, 190, label="softmax", lsize=12)
    f.text(522, 212, "按行", size=11.5, color=MUTED)
    f.grid(555, 122, 6, 6, 20, lambda i, j: PINK if j == i else (f"rgba(232,74,112,{0.15 + 0.1 * j})" if j < i else GRAY_SOFT), gap=3)
    f.text(624, 285, "每行和为 1", size=12.5, color=MUTED)
    f.text(710, 196, "×", size=20)
    f.box(735, 120, 70, 140, "V", kind="green", sub="n×d_v")
    f.arrow(815, 190, 850, 190)
    f.text(865, 196, "O", size=16, weight=700)
    f.note(60, 318, 780, 40, "计算 O(n²·d)；朴素实现要把 n×n 的 S 写回显存——这正是 FlashAttention 要消掉的东西", kind="amber")
    return f


def softmax_scale():
    f = Fig(900, 330, "不缩放时 softmax 饱和", "d_k 越大点积方差越大，softmax 接近 one-hot，梯度接近 0")
    f.heading("为什么要除以 √d_k", "q、k 各维独立、均值 0 方差 1 时，q·k 的方差 = d_k；同一组 logits 放大后 softmax 变尖")
    logits = [1.2, 0.4, -0.3, 0.9, -1.0, 0.1]
    def sm(z):
        m = max(z)
        e = [math.exp(v - m) for v in z]
        s = sum(e)
        return [v / s for v in e]
    for k, (scale, name, c) in enumerate([(1, "除以 √d_k 后（方差≈1）", GREEN), (8, "不缩放，d_k=64（标准差×8）", PINK)]):
        x0 = 70 + k * 420
        p = sm([v * scale for v in logits])
        f.text(x0 + 160, 105, name, size=14.5, weight=700, color=c)
        f.bars(x0, 120, 320, 150, p, labels=[f"k{i + 1}" for i in range(6)], colors=[c] * 6, vmax=1.0, fmt=lambda v: f"{v:.2f}")
    f.text(450, 318, "右图几乎是 one-hot：非最大项的梯度 ∂p/∂z ≈ 0，训练初期学不动", size=13, color=MUTED)
    return f


def kv_sharing():
    f = Fig(900, 360, "MHA、GQA、MQA 的 KV 头共享", "8 个 Q 头不变；MHA 8 组 KV，GQA 2 组，MQA 1 组")
    f.heading("MHA → GQA → MQA：Q 头不变，只减少 KV 头", "连线表示哪个 Q 头读哪组 K/V；KV cache 大小正比于 KV 头数")
    cols = [("MHA", 8, "KV cache ×1"), ("GQA（g=2）", 2, "KV cache ×1/4"), ("MQA", 1, "KV cache ×1/8")]
    for k, (name, g, cap) in enumerate(cols):
        x0 = 40 + k * 290
        f.text(x0 + 120, 100, name, size=16, weight=700)
        for i in range(8):
            f.box(x0 + i * 30, 120, 24, 30, "", kind="blue", rx=5)
        f.text(x0 - 8, 140, "Q", size=13, anchor="end", color=BLUE, weight=700)
        kw = 240 / g
        for j in range(g):
            bx = x0 + j * kw + (kw - min(kw - 6, 60)) / 2
            bw = min(kw - 6, 60) if g > 1 else 60
            if g == 1:
                bx = x0 + 90
            f.box(bx, 240, bw if g > 1 else 60, 34, "", kind="green", rx=6)
            for i in range(8):
                if i * g // 8 == j:
                    f.line(x0 + i * 30 + 12, 150, bx + (bw if g > 1 else 60) / 2, 240, color=LINE, sw=1.4)
        f.text(x0 - 8, 262, "KV", size=13, anchor="end", color=GREEN, weight=700)
        f.text(x0 + 120, 305, cap, size=13.5, weight=600)
    f.text(450, 340, "代价：KV 头越少，表达能力越弱；GQA 在质量和显存之间折中，是 Llama 2-70B 之后的默认选择", size=12.5, color=MUTED)
    return f


def mla():
    f = Fig(900, 400, "MLA 低秩 KV 压缩与矩阵吸收", "隐藏状态先压成 c_KV 并缓存，计算时用上投影还原 K、V；推理时上投影吸收进 Q 与输出投影")
    f.heading("MLA：只缓存一个低维 latent", "DeepSeek-V2：d=5120，128 头，每 token 每层只存 512 + 64 维")
    f.box(40, 170, 90, 50, "h_t", kind="gray", sub="d = 5120")
    f.arrow(130, 195, 200, 195, label="W_DKV")
    f.box(200, 165, 120, 60, "c_KV", kind="accent", sub="512 维 · 缓存")
    f.arrow(320, 182, 420, 128, label="W_UK", loff=(-6, -8))
    f.arrow(320, 208, 420, 262, label="W_UV", loff=(-6, 14))
    f.box(420, 100, 170, 50, "K（128 头）", kind="blue", sub="不缓存，现算")
    f.box(420, 240, 170, 50, "V（128 头）", kind="green", sub="不缓存，现算")
    f.arrow(130, 210, 200, 300, color=PINK)
    f.box(200, 280, 120, 50, "k_R", kind="pink", sub="64 维 RoPE · 缓存")
    f.text(260, 352, "decoupled RoPE key（全头共享）", size=12, color=PINK)
    f.box(640, 90, 230, 210, "", kind="plain")
    f.text(755, 120, "推理时的矩阵吸收", size=14.5, weight=700)
    f.text(755, 152, "q·kᵀ = q·(W_UK c)ᵀ", size=13.5, mono=True)
    f.text(755, 178, "= (q·W_UKᵀ)·cᵀ", size=13.5, mono=True)
    f.text(755, 210, "把 W_UK 并进 Q 投影，", size=12.5, color=MUTED)
    f.text(755, 230, "直接和 c_KV 做点积；", size=12.5, color=MUTED)
    f.text(755, 258, "W_UV 同理并进 W_O", size=12.5, color=MUTED)
    f.text(755, 284, "→ 永远不展开 K、V", size=12.5, color=ACCENT, weight=600)
    f.note(420, 340, 450, 38, "RoPE 夹在 q 与 k 之间，会破坏吸收 → 位置信息单独走 k_R", kind="pink", size=12.5)
    return f


def flash_tiling():
    f = Fig(900, 390, "FlashAttention 的分块计算", "Q 块常驻 SRAM，循环读入 K、V 块，用 online softmax 累积输出，不把 n×n 矩阵写回 HBM")
    f.heading("FlashAttention：分块 + online softmax", "计算量不变；省掉的是 n×n 分数矩阵在 HBM 上的读写")
    f.rect(40, 90, 380, 270, fill=GRAY_SOFT, stroke="none", rx=14)
    f.text(60, 115, "HBM（大、慢 ~3 TB/s）", size=13.5, anchor="start", color=MUTED, weight=700)
    for i in range(4):
        f.box(60, 135 + i * 52, 70, 42, f"Q{i + 1}", kind="blue", size=13)
        f.box(160, 135 + i * 52, 70, 42, f"K{i + 1}", kind="blue", size=13)
        f.box(250, 135 + i * 52, 70, 42, f"V{i + 1}", kind="green", size=13)
    f.box(340, 135, 60, 200, "O", kind="accent", size=14)
    f.rect(500, 90, 360, 270, fill=ACCENT_SOFT, stroke="none", rx=14)
    f.text(520, 115, "SRAM（小、快 ~20 TB/s）", size=13.5, anchor="start", color=ACCENT, weight=700)
    f.box(520, 140, 70, 42, "Q2", kind="blue", size=13)
    f.box(610, 140, 70, 42, "Kj", kind="blue", size=13)
    f.box(700, 140, 70, 42, "Vj", kind="green", size=13)
    f.box(520, 205, 320, 46, "S = Q2·Kjᵀ（小块）→ 更新 m、ℓ", kind="plain", size=13)
    f.box(520, 270, 320, 46, "O2 ← O2·e^(m_old−m) + P·Vj", kind="plain", size=13, mono=True)
    f.text(680, 342, "对 j = 1..4 循环，结束后一次性写回 O2", size=12.5, color=MUTED)
    f.arrow(130, 208, 518, 160, color=BLUE, dash="5 4")
    f.arrow(320, 160, 700, 140, color=GREEN, dash="5 4")
    return f


def rope_rotation():
    f = Fig(900, 380, "RoPE 把位置变成旋转角", "同一对维度上，位置 m 旋转 mθ；两个向量的夹角只取决于位置差")
    f.heading("RoPE：每两维是一个平面，位置 m 就转 m·θ 角", "q 转 mθ、k 转 nθ，内积只看夹角 (m−n)θ —— 绝对位置的操作，相对位置的效果")
    for k, (m, n, cap) in enumerate([(2, 0, "m=2, n=0"), (5, 3, "m=5, n=3")]):
        cx, cy, R = 200 + k * 300, 230, 105
        f.circle(cx, cy, R, fill="none", stroke=LINE)
        f.line(cx - R - 10, cy, cx + R + 10, cy, color=LINE)
        f.line(cx, cy - R - 10, cx, cy + R + 10, color=LINE)
        th = 0.42
        kang = [0.25, 1.45][k]
        for (p, c, s, a) in [(m, BLUE, "q", kang + (m - n) * th), (n, GREEN, "k", kang)]:
            f.arrow(cx, cy, cx + R * math.cos(a), cy - R * math.sin(a), color=c, sw=2.6)
            f.text(cx + (R + 18) * math.cos(a), cy - (R + 18) * math.sin(a) + 5, f"{s}·e^(i{p}θ)", size=12.5, color=c, weight=600)
        f.text(cx, cy + R + 36, cap + f"：相差 {m - n} 格", size=13.5, weight=600)
    f.box(660, 120, 210, 210, "", kind="plain")
    f.text(765, 150, "两个例子", size=14, weight=700)
    f.text(765, 176, "q 与 k 的初始方向不同，", size=12.5, color=MUTED)
    f.text(765, 198, "但两图里 q 都比 k", size=12.5, color=MUTED)
    f.text(765, 220, "多转了 2θ。", size=12.5, color=MUTED)
    f.text(765, 256, "⟨R_m q, R_n k⟩", size=14, mono=True)
    f.text(765, 280, "= Re[q k̄ e^{i(m−n)θ}]", size=13, mono=True)
    f.text(765, 310, "只依赖 m−n", size=13, color=ACCENT, weight=700)
    return f


def rope_freqs():
    f = Fig(900, 360, "RoPE 不同维度的频率", "高频维度在训练长度内转很多圈，低频维度连一圈都没转完，外推时出现未见过的角度")
    f.heading("高频转得快、低频转得慢：外推的问题出在低频维", "横轴是位置，纵轴是 cos(m·θ_j)；阴影是训练长度 L 以内")
    X, Y, W, H = 80, 100, 760, 200
    L = 0.55
    f.rect(X, Y, W * L, H, fill=GREEN_SOFT, stroke="none", rx=4)
    f.text(X + W * L / 2, Y + H + 22, "训练长度 L 以内", size=12.5, color=GREEN)
    f.text(X + W * L + 120, Y + H + 22, "外推区（> L）", size=12.5, color=PINK)
    f.axes(X, Y, W, H)
    f.line(X, Y + H / 2, X + W, Y + H / 2, color=LINE, dash="3 3")
    f.curve(lambda t: math.cos(t * 60), 0, 1, X, Y, W, H, (0, 1), (-1.15, 1.15), color=BLUE, sw=1.4, n=500)
    f.curve(lambda t: math.cos(t * 4.2), 0, 1, X, Y, W, H, (0, 1), (-1.15, 1.15), color=PINK, sw=3)
    f.legend(620, 88, [(BLUE, "高频维（j 小）：局部位置"), (PINK, "低频维（j 大）：长程位置")])
    f.text(X + W * 0.78, Y + 38, "这些角度训练时没见过", size=12.5, color=PINK, weight=600)
    return f


def rope_scaling():
    f = Fig(900, 380, "PI、NTK-aware、YaRN 对各维度的缩放", "横轴是维度频率，纵轴是位置被压缩的倍数；PI 全维压 s 倍，NTK 高频不动低频压缩，YaRN 分三段")
    f.heading("长度外推三种思路：对每一维压多少倍", "目标长度 = s × 训练长度；纵轴 = 该维度的“位置压缩倍数”，1 表示不动")
    X, Y, W, H = 90, 100, 560, 220
    f.axes(X, Y, W, H, xlabel="维度 j（左高频 → 右低频）", ylabel="压缩倍数",
           yticks=[(Y + H - H * 0 / 4, "1"), (Y + H - H * 3 / 4 * 1.0, "s")])
    yr = (1, 5)
    def to(v):
        return v
    f.curve(lambda t: 4.0, 0, 1, X, Y, W, H, (0, 1), (1, 4.6), color=MUTED, dash="6 4", label="PI：全部 ÷s", lat=0.05)
    f.curve(lambda t: 4.0 ** t, 0, 1, X, Y, W, H, (0, 1), (1, 4.6), color=BLUE, label="NTK-aware", lat=0.55)
    def yarn(t):
        if t < 0.35:
            return 1.0
        if t > 0.7:
            return 4.0
        return 1 + 3 * (t - 0.35) / 0.35
    f.curve(yarn, 0, 1, X, Y, W, H, (0, 1), (1, 4.6), color=PINK, sw=3, label="YaRN", lat=0.36)
    f.box(690, 110, 180, 200, "", kind="plain")
    f.text(780, 140, "三种做法", size=14, weight=700)
    for i, (c, s) in enumerate([(MUTED, "PI：等比压缩，"), (MUTED, "高频也被压，局部变糊"),
                                (BLUE, "NTK：调大 base，"), (BLUE, "压缩平滑过渡"),
                                (PINK, "YaRN：高频不动、低频"), (PINK, "插值、中间渐变 + 温度")]):
        f.text(780, 170 + i * 22, s, size=12.5, color=c)
    return f


def norm_positions():
    f = Fig(900, 330, "Post-Norm 与 Pre-Norm", "Post-Norm 的 Norm 在残差相加之后，Pre-Norm 的 Norm 在子层之前，主干保持恒等")
    f.heading("Norm 放在哪儿：一个位置决定了深层能不能训稳", "左：原始 Transformer；右：GPT-2 之后的主流")
    for k, (name, pre) in enumerate([("Post-Norm：x = Norm(x + F(x))", False), ("Pre-Norm：x = x + F(Norm(x))", True)]):
        x0 = 60 + k * 430
        f.text(x0 + 170, 95, name, size=14.5, weight=700, mono=False)
        cx = x0 + 60
        f.arrow(cx, 300, cx, 110, color=ACCENT if pre else MUTED, sw=2.4)
        if pre:
            f.box(cx + 50, 210, 90, 36, "Norm", kind="gray", size=13)
            f.box(cx + 170, 205, 110, 46, "F（子层）", kind="blue", size=13)
            f.arrow(cx, 270, cx + 50, 236)
            f.arrow(cx + 140, 228, cx + 170, 228)
            f.path_arrow([(cx + 225, 205), (cx + 225, 160), (cx + 12, 160)])
            f.circle(cx, 160, 11, fill=WHITE, stroke=ACCENT, label="+", size=15, color=ACCENT)
            f.text(cx + 190, 300, "主干从头到尾没有 Norm：", size=12.5, color=GREEN)
            f.text(cx + 190, 320, "梯度有一条恒等通路", size=12.5, color=GREEN)
        else:
            f.box(cx + 60, 205, 110, 46, "F（子层）", kind="blue", size=13)
            f.arrow(cx, 260, cx + 60, 236)
            f.path_arrow([(cx + 115, 205), (cx + 115, 180), (cx + 12, 180)])
            f.circle(cx, 180, 11, fill=WHITE, stroke=MUTED, label="+", size=15)
            f.box(cx - 40, 125, 80, 32, "Norm", kind="pink", size=13)
            f.text(cx + 200, 300, "每层都要穿过 Norm：", size=12.5, color=PINK)
            f.text(cx + 200, 320, "深层梯度被反复缩放，需要 warmup", size=12.5, color=PINK)
    return f


def activations():
    f = Fig(900, 340, "ReLU、GeLU 与 SiLU", "三种激活函数在 0 附近的形状")
    f.heading("激活函数：从硬截断到平滑门控", "GeLU = x·Φ(x)，SiLU = x·σ(x)；平滑、负半轴有小负值、处处可导")
    X, Y, W, H = 80, 90, 460, 220
    f.axes(X, Y, W, H, xticks=[(X + W / 2, "0")], yticks=[(Y + H * 0.75, "0")])
    xr, yr = (-4, 4), (-1, 3)
    f.curve(lambda t: max(0, t), -4, 4, X, Y, W, H, xr, yr, color=MUTED, dash="6 4", label="ReLU", lat=2.6)
    f.curve(lambda t: t * 0.5 * (1 + math.erf(t / math.sqrt(2))), -4, 4, X, Y, W, H, xr, yr, color=BLUE, label="GeLU", lat=1.4)
    f.curve(lambda t: t / (1 + math.exp(-t)), -4, 4, X, Y, W, H, xr, yr, color=PINK, label="SiLU / Swish", lat=-3.3)
    f.box(580, 100, 290, 200, "", kind="plain")
    f.text(725, 130, "SwiGLU 多了一路“门”", size=14, weight=700)
    f.text(725, 162, "FFN(x) = W₂(SiLU(W₁x) ⊙ W₃x)", size=12.5, mono=True)
    f.text(725, 196, "W₁ 路决定“开多大”，", size=12.5, color=MUTED)
    f.text(725, 218, "W₃ 路提供“内容”，逐元素相乘。", size=12.5, color=MUTED)
    f.text(725, 252, "三个矩阵，中间维取 8d/3", size=12.5, color=ACCENT, weight=600)
    f.text(725, 274, "参数量与 4d 的两矩阵 FFN 相同", size=12.5, color=ACCENT)
    return f


def swiglu():
    f = Fig(900, 300, "SwiGLU FFN 结构", "输入分两路线性投影，一路过 SiLU 作门，逐元素相乘后投影回 d 维")
    f.heading("SwiGLU FFN：两路上投影 + 门控 + 下投影", "d → d_ff（两路）→ d；d_ff ≈ 8d/3，再取 128 或 256 的倍数")
    f.box(40, 140, 90, 50, "x", kind="gray", sub="d")
    f.arrow(130, 155, 200, 115)
    f.arrow(130, 175, 200, 215)
    f.box(200, 90, 140, 50, "W₁ (gate)", kind="amber", sub="d → d_ff")
    f.box(200, 190, 140, 50, "W₃ (up)", kind="amber", sub="d → d_ff")
    f.arrow(340, 115, 390, 115)
    f.box(390, 90, 100, 50, "SiLU", kind="pink")
    f.arrow(490, 115, 555, 152)
    f.arrow(340, 215, 555, 178)
    f.circle(570, 165, 16, fill=WHITE, stroke=INK, label="⊙", size=16)
    f.arrow(586, 165, 640, 165)
    f.box(640, 140, 140, 50, "W₂ (down)", kind="amber", sub="d_ff → d")
    f.arrow(780, 165, 840, 165)
    f.text(860, 170, "y", size=16, weight=700)
    f.text(450, 275, "参数：3·d·d_ff = 3·d·(8d/3) = 8d² ，与 ReLU FFN（2·d·4d）相同", size=13, color=MUTED)
    return f


def bpe():
    f = Fig(900, 380, "BPE 合并过程", "从字符开始，每轮合并最高频的相邻对，词表逐步增长")
    f.heading("BPE：反复合并最高频的相邻对", "语料：low ×5、lower ×2、newest ×6、widest ×3（例子来自 Sennrich et al. 2016）")
    rows = [
        ("初始", ["l o w", "l o w e r", "n e w e s t", "w i d e s t"], None),
        ("第 1 轮", ["l o w", "l o w e r", "n e w es t", "w i d es t"], "e + s → es（9 次）"),
        ("第 2 轮", ["l o w", "l o w e r", "n e w est", "w i d est"], "es + t → est（9 次）"),
        ("第 3 轮", ["lo w", "lo w e r", "n e w est", "w i d est"], "l + o → lo（7 次）"),
        ("第 4 轮", ["low", "low e r", "n e w est", "w i d est"], "lo + w → low（7 次）"),
    ]
    for i, (name, ws, rule) in enumerate(rows):
        y = 95 + i * 54
        f.text(60, y + 25, name, size=13.5, weight=700, anchor="start")
        x = 130
        for k, w in enumerate(ws):
            toks = w.split(" ")
            x += 18 if k else 0
            for t in toks:
                tw = 10 + 8 * len(t)
                hi = rule and (t in ("es", "est", "lo", "low") and t in rule)
                f.box(x, y + 6, tw, 28, t, kind="accent" if hi else "plain", size=12.5, weight=500, rx=6, mono=True)
                x += tw + 3
        if rule:
            f.text(720, y + 26, rule, size=13, anchor="start", color=ACCENT)
    f.text(450, 370, "每次合并都把新 token 加进词表、记下合并规则；编码新文本时按规则顺序重放", size=12.5, color=MUTED)
    return f


def sampling():
    f = Fig(900, 380, "temperature、top-k 与 top-p", "同一个下一 token 分布在三种截断下保留的候选")
    f.heading("采样参数怎么改分布", "temperature 先改形状，top-k / top-p / min-p 再决定保留哪些候选，最后重新归一化")
    p = [0.38, 0.22, 0.14, 0.09, 0.06, 0.04, 0.03, 0.02, 0.015, 0.005]
    labels = ["的", "了", "是", "在", "和", "有", "也", "就", "都", "要"]
    def panel(x0, title, keep, note):
        f.text(x0 + 125, 100, title, size=14.5, weight=700)
        cols = [ACCENT if keep(i) else GRAY_SOFT for i in range(10)]
        f.bars(x0, 115, 250, 170, p, labels=labels, colors=cols, vmax=0.42, lsize=11.5)
        f.text(x0 + 125, 330, note, size=12.5, color=MUTED)
    panel(40, "top-k（k=3）", lambda i: i < 3, "固定留 3 个，不管分布多尖")
    cum = 0
    keep_p = []
    for v in p:
        keep_p.append(cum < 0.9)
        cum += v
    panel(330, "top-p（p=0.9）", lambda i: keep_p[i], "累计到 90% 为止：这里留 6 个")
    panel(620, "min-p（0.1）", lambda i: p[i] >= 0.1 * p[0], "≥ 0.1×最大概率 0.38，留 6 个")
    f.text(450, 362, "分布很尖时 top-p / min-p 自动只留一两个，分布平时留得多；top-k 做不到这种自适应", size=12.5, color=INK)
    return f


def temperature():
    f = Fig(900, 300, "temperature 对分布的影响", "T 小于 1 分布更尖，T 大于 1 更平")
    f.heading("temperature：softmax(z / T)", "同一组 logits，T 越小越接近 greedy，越大越接近均匀")
    z = [2.0, 1.2, 0.6, 0.1, -0.5, -1.0]
    def sm(T):
        e = [math.exp(v / T) for v in z]
        s = sum(e)
        return [v / s for v in e]
    for k, (T, c) in enumerate([(0.5, PINK), (1.0, ACCENT), (2.0, GREEN)]):
        x0 = 50 + k * 280
        f.text(x0 + 120, 100, f"T = {T}", size=15, weight=700, color=c)
        f.bars(x0, 110, 240, 150, sm(T), colors=[c] * 6, vmax=0.8, fmt=lambda v: f"{v:.2f}")
    return f


def teacher_forcing():
    f = Fig(900, 340, "teacher forcing 与自回归推理", "训练时每个位置以真实前缀为条件并行算损失；推理时每步以自己生成的 token 为输入")
    f.heading("训练并行、推理串行：同一个模型的两种用法", "上：teacher forcing，一次前向算出所有位置的损失；下：逐个生成，错了就沿错的走")
    words = ["我", "爱", "北京", "天安门"]
    f.text(60, 120, "训练", size=14, weight=700, anchor="start", color=GREEN)
    f.tokens(130, 100, ["<s>"] + words[:3], w=70, kind="green")
    f.tokens(130, 160, words, w=70, kind="plain")
    for i in range(4):
        f.arrow(165 + i * 76, 130, 165 + i * 76, 158, color=GREEN)
    f.text(480, 150, "输入 = 真实序列右移一位", size=12.5, anchor="start", color=MUTED)
    f.text(480, 172, "loss = Σ −log p(真实下一 token)", size=12.5, anchor="start", mono=True)
    f.text(60, 255, "推理", size=14, weight=700, anchor="start", color=PINK)
    seq = ["<s>", "我", "爱", "上海"]
    for i in range(4):
        x = 130 + i * 100
        f.box(x, 235, 70, 32, seq[i], kind="pink" if i == 3 else "plain", size=13, weight=500, rx=7)
        if i < 3:
            f.path_arrow([(x + 70, 251), (x + 100, 251)], color=PINK)
    f.text(560, 245, "第 3 步采到“上海”，", size=12.5, anchor="start", color=PINK)
    f.text(560, 267, "之后都以这个前缀为条件 → exposure bias", size=12.5, anchor="start", color=PINK)
    return f


def objectives():
    f = Fig(900, 330, "几种预训练目标", "因果 LM、MLM、span corruption、FIM、MTP 的输入与预测目标")
    f.heading("几种训练目标：输入长什么样、预测什么", "灰色 = 输入里可见；紫色 = 要预测的位置")
    rows = [
        ("因果 LM", ["A", "B", "C", "D", "E"], [0, 1, 1, 1, 1], "每个位置预测下一个"),
        ("MLM（BERT）", ["A", "[M]", "C", "[M]", "E"], [0, 1, 0, 1, 0], "只预测被 mask 的 15%"),
        ("Span corruption", ["A", "<X>", "D", "E", "→ B C"], [0, 1, 0, 0, 1], "连续片段换哨兵，解码器补全"),
        ("FIM（代码）", ["<PRE>A", "<SUF>E", "<MID>", "B", "C D"], [0, 0, 0, 1, 1], "前缀+后缀 → 生成中间"),
        ("MTP（DeepSeek-V3）", ["A", "B", "C", "+1", "+2"], [0, 0, 0, 1, 1], "一个位置额外预测后面第 2 个 token"),
    ]
    for i, (name, toks, tgt, cap) in enumerate(rows):
        y = 88 + i * 46
        f.text(50, y + 21, name, size=13.5, weight=700, anchor="start")
        f.tokens(230, y, toks, w=68, h=30, kinds=["accent" if t else "gray" for t in tgt], size=12.5)
        f.text(620, y + 20, cap, size=12.5, anchor="start", color=MUTED)
    return f


def arch_timeline():
    f = Fig(900, 420, "主流开源模型结构对比", "GPT-2、Llama、Qwen、Mistral、DeepSeek、Gemma 在归一化、位置、FFN、注意力上的选择")
    f.heading("主流结构对比：改动都集中在四个位置", "归一化 · 位置编码 · FFN · 注意力（KV）；绿色是相对 GPT-2 的改动")
    cols = ["归一化", "位置", "FFN", "注意力 / KV", "其他"]
    rows = [
        ("GPT-2", ["LayerNorm Pre", "可学习绝对", "GeLU 4d", "MHA", "tied emb"], [0, 0, 0, 0, 0]),
        ("Llama 2/3", ["RMSNorm Pre", "RoPE", "SwiGLU", "GQA", "128K 词表(L3)"], [1, 1, 1, 1, 1]),
        ("Qwen2.5 / 3", ["RMSNorm", "RoPE", "SwiGLU", "GQA+QK-Norm(3)", "QKV bias(2.5)"], [1, 1, 1, 1, 1]),
        ("Mixtral", ["RMSNorm", "RoPE", "MoE 8×top2", "GQA+SWA", ""], [1, 1, 1, 1, 0]),
        ("DeepSeek-V3", ["RMSNorm", "RoPE(解耦)", "MoE 256+1", "MLA", "MTP · FP8"], [1, 1, 1, 1, 1]),
        ("Gemma 2", ["RMS 前后夹", "RoPE", "GeGLU", "局部/全局交替", "soft-cap"], [1, 1, 1, 1, 1]),
    ]
    x0, cw = 170, 140
    for j, c in enumerate(cols):
        f.text(x0 + j * cw + cw / 2, 100, c, size=13.5, weight=700, color=MUTED)
    for i, (name, cells, ch) in enumerate(rows):
        y = 115 + i * 48
        f.text(60, y + 25, name, size=14, weight=700, anchor="start")
        for j, s in enumerate(cells):
            if s:
                f.box(x0 + j * cw + 4, y + 4, cw - 8, 34, s, kind="green" if ch[j] else "gray", size=12.5, weight=500, rx=7)
    return f


def logit_softcap():
    f = Fig(900, 280, "logit soft-capping", "c·tanh(z/c) 把 logits 平滑地限制在 ±c 内")
    f.heading("logit soft-capping（Gemma 2）：z → c·tanh(z / c)", "小 logits 几乎不变，大 logits 被压到 ±c；防止注意力或输出 logits 失控增长")
    X, Y, W, H = 120, 80, 660, 170
    f.axes(X, Y, W, H, xticks=[(X + W / 2, "0")])
    xr, yr = (-60, 60), (-60, 60)
    f.curve(lambda t: t, -60, 60, X, Y, W, H, xr, yr, color=MUTED, dash="6 4", label="恒等", lat=40)
    f.curve(lambda t: 30 * math.tanh(t / 30), -60, 60, X, Y, W, H, xr, yr, color=PINK, label="c=30", lat=45)
    return f


FIGS = {
    "arch-families": arch_families,
    "block-flow": block_flow,
    "param-split": param_split,
    "sdpa": sdpa,
    "softmax-scale": softmax_scale,
    "kv-sharing": kv_sharing,
    "mla": mla,
    "flash-tiling": flash_tiling,
    "rope-rotation": rope_rotation,
    "rope-freqs": rope_freqs,
    "rope-scaling": rope_scaling,
    "norm-positions": norm_positions,
    "activations": activations,
    "swiglu": swiglu,
    "bpe": bpe,
    "sampling": sampling,
    "temperature": temperature,
    "teacher-forcing": teacher_forcing,
    "objectives": objectives,
    "arch-compare": arch_timeline,
    "logit-softcap": logit_softcap,
}
