import math

from lib import *  # noqa: F401,F403


def data_pipeline():
    f = Fig(900, 410, "预训练数据清洗漏斗", "从原始网页到可训练数据的各个阶段，每一步都丢掉一部分")
    f.heading("数据流水线：便宜的先做，贵的后做", "条宽示意剩余数据量（量级参考 RefinedWeb / FineWeb 报告，不同管线差异很大）")
    stages = [("原始 HTML（Common Crawl）", 1.00, "gray", "URL 过滤、正文抽取"),
              ("正文文本", 0.62, "blue", "语言识别 fastText LID"),
              ("目标语种", 0.48, "blue", "启发式规则（长度、符号、重复）"),
              ("规则过滤后", 0.30, "accent", "去重：URL → 精确 → MinHash"),
              ("去重后", 0.16, "accent", "质量分类器 / 困惑度 / LLM 打分"),
              ("高质量子集", 0.08, "green", "安全与 PII、去污染、领域标注")]
    for i, (name, frac, kind, op) in enumerate(stages):
        y = 92 + i * 50
        w = 200 + 320 * frac
        f.box(40 + (520 - w) / 2, y, w, 36, name, kind=kind, size=13)
        if i < len(stages) - 1:
            f.text(600, y + 48, "↓ " + op, size=12.5, color=MUTED, anchor="start")
    f.text(300, 392, "每一步都要用小模型训练验证下游效果，而不是只看留下了多少数据", size=12.5, color=ACCENT, weight=600)
    return f


def minhash():
    f = Fig(900, 370, "MinHash + LSH 近似去重", "文档切成 shingle，算 k 个最小哈希组成签名，签名分 b 个 band，任一 band 完全相同即为候选重复对")
    f.heading("MinHash + LSH：把“找相似文档”变成“哈希桶碰撞”", "两篇文档 MinHash 某一位相等的概率 = 它们 shingle 集合的 Jaccard 相似度")
    f.box(40, 100, 160, 70, "文档 A", kind="blue", sub="“the cat sat on…”")
    f.box(40, 220, 160, 70, "文档 B", kind="blue", sub="“the cat sat in…”")
    f.arrow(200, 135, 250, 135, label="5-gram")
    f.arrow(200, 255, 250, 255)
    f.box(250, 105, 120, 60, "shingle 集合", kind="plain", size=13)
    f.box(250, 225, 120, 60, "shingle 集合", kind="plain", size=13)
    f.arrow(370, 135, 410, 135, label="k 个哈希")
    f.arrow(370, 255, 410, 255)
    va = [3, 17, 8, 2, 11, 5, 9, 14, 6]
    vb = [3, 17, 8, 7, 11, 5, 9, 14, 1]
    for row, vals, y in [(0, va, 115), (1, vb, 235)]:
        for i, v in enumerate(vals):
            band = i // 3
            same = va[i] == vb[i]
            k = ["accent", "amber", "green"][band]
            f.box(415 + i * 36 + band * 10, y, 32, 40, str(v), kind=k if same else "pink", size=13, weight=600, rx=6)
    for b in range(3):
        x = 415 + b * 118
        f.brace(x, x + 104, 285, f"band {b + 1}", color=MUTED)
    f.text(620, 345, "band 1 完全相同 → 两篇落入同一个桶 → 候选对，再精确算 Jaccard", size=13, color=ACCENT, weight=600)
    f.text(820, 145, "签名 A", size=12.5, color=MUTED, anchor="start")
    f.text(820, 265, "签名 B", size=12.5, color=MUTED, anchor="start")
    return f


def lsh_curve():
    f = Fig(900, 320, "LSH 的 S 型命中曲线", "b 个 band、每 band r 行时，相似度 s 的文档对被选为候选的概率 1-(1-s^r)^b")
    f.heading("band / row 怎么设：命中概率 1 − (1 − sʳ)ᵇ 是一条 S 曲线", "阈值约在 (1/b)^(1/r)；r 越大曲线越陡、越不容易误报")
    X, Y, W, H = 90, 90, 520, 190
    f.axes(X, Y, W, H, xlabel="Jaccard 相似度 s", ylabel="成为候选的概率",
           xticks=[(X + W * k / 4, f"{k / 4:.2f}") for k in range(5)], yticks=[(Y, "1"), (Y + H, "0")])
    for (b, r, c, lat) in [(20, 5, ACCENT, 0.52), (14, 8, PINK, 0.78), (9, 13, GREEN, 0.97)]:
        f.curve(lambda s, b=b, r=r: 1 - (1 - s ** r) ** b, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=c,
                label=f"b={b}, r={r}", lat=lat)
    f.box(650, 100, 220, 170, "", kind="plain")
    f.text(760, 130, "FineWeb 的设置", size=14, weight=700)
    f.text(760, 160, "112 个哈希 = 14 band × 8 行", size=12.5)
    f.text(760, 186, "≈ 75% 相似时命中约 77%", size=12.5, color=MUTED)
    f.text(760, 220, "想抓更低相似度 → 减小 r", size=12.5, color=MUTED)
    f.text(760, 244, "想少误报 → 增大 r", size=12.5, color=MUTED)
    return f


def mixing_phases():
    f = Fig(900, 330, "分阶段数据配比", "主体阶段以网页为主保证多样性，退火阶段上调数学、代码和高质量数据比例")
    f.heading("分阶段配比：前期求多样，退火阶段堆高质量", "示意数字，参考 Llama 3、OLMo 2、MiniCPM 等报告的做法")
    phases = [("主体预训练（~95% token）", [0.55, 0.17, 0.15, 0.08, 0.05]),
              ("退火 / mid-training", [0.25, 0.25, 0.25, 0.05, 0.20])]
    names = ["通用网页", "代码", "数学/推理", "多语言", "高质量/合成"]
    cols = [GRAY_SOFT, BLUE, AMBER, GREEN, ACCENT]
    for k, (pname, fr) in enumerate(phases):
        y = 100 + k * 90
        f.text(40, y + 30, pname, size=13.5, weight=700, anchor="start")
        x = 250
        for i, v in enumerate(fr):
            w = 560 * v
            f.rect(x, y + 5, w, 44, fill=cols[i], stroke=WHITE, sw=2, rx=6)
            if w > 50:
                f.text(x + w / 2, y + 32, f"{v:.0%}", size=12.5, color=INK if i == 0 else WHITE, weight=700)
            x += w
    f.legend(250, 290, [], size=12)
    for i, (c, s) in enumerate(zip(cols, names)):
        f.rect(250 + i * 115, 283, 14, 10, fill=c, stroke=LINE if i == 0 else "none", rx=2, sw=1)
        f.text(270 + i * 115, 293, s, size=12.5, anchor="start")
    return f


def packing():
    f = Fig(900, 360, "文档打包与文档内 mask", "多篇文档拼成一条序列，注意力 mask 是块对角的因果矩阵")
    f.heading("Packing：拼满上下文，但不让文档互相看", "左：三篇文档拼成一条 12-token 的序列；右：文档内因果 mask（块对角下三角）")
    lens = [5, 4, 3]
    cols = [BLUE, AMBER, GREEN]
    softs = [BLUE_SOFT, AMBER_SOFT, GREEN_SOFT]
    x = 40
    for d, n in enumerate(lens):
        for i in range(n):
            f.rect(x, 120, 30, 34, fill=softs[d], stroke=cols[d], rx=5)
            x += 32
        x += 0
    f.text(40, 105, "doc1 | doc2 | doc3（中间各有 EOS）", size=12.5, anchor="start", color=MUTED)
    f.text(40, 190, "cu_seqlens = [0, 5, 9, 12]", size=14, anchor="start", mono=True)
    f.text(40, 222, "flash_attn_varlen 按此切开", size=12.5, anchor="start", color=MUTED)
    f.text(40, 262, "不加 mask：doc3 能看到 doc1，", size=12.5, anchor="start", color=PINK)
    f.text(40, 284, "模型学到“不相关文档之间的关联”", size=12.5, anchor="start", color=PINK)
    starts = [0, 5, 9]
    def doc(i):
        for k, s in enumerate(starts[::-1]):
            if i >= s:
                return len(starts) - 1 - k
    def c(i, j):
        if j > i:
            return None
        if doc(i) == doc(j):
            return cols[doc(i)]
        return GRAY_SOFT
    f.grid(560, 95, 12, 12, 19, c, gap=2)
    return f


def isoflop():
    f = Fig(900, 380, "Chinchilla 的 isoFLOP 曲线", "固定算力下，loss 随模型大小呈 U 型；各算力下最优点连线给出最优 N 随 C 的增长")
    f.heading("Chinchilla 方法二：isoFLOP 曲线", "每条曲线是同一算力预算下不同模型大小的最终 loss；谷底就是该预算的最优模型")
    X, Y, W, H = 90, 90, 520, 230
    f.axes(X, Y, W, H, xlabel="模型参数 N（对数）", ylabel="最终 loss")
    mins = []
    for k, (c, col) in enumerate([(0, "#b9b2ea"), (1, "#9387dc"), (2, ACCENT), (3, "#3f3394")]):
        xm = 0.2 + 0.2 * k
        ym = 0.75 - 0.17 * k
        mins.append((xm, ym))
        f.curve(lambda t, xm=xm, ym=ym: ym - 0.0 + 2.2 * (t - xm) ** 2, xm - 0.2, xm + 0.2, X, Y, W, H, (0, 1), (0, 1), color=col, sw=2.4)
    pts = [(X + W * x, Y + H - H * y) for x, y in mins]
    for p in pts:
        f.circle(p[0], p[1], 5, fill=PINK, stroke=PINK)
    f.poly(pts, color=PINK, sw=1.8, dash="5 4")
    f.text(pts[-1][0] + 10, pts[-1][1] + 22, "最优点", size=12.5, color=PINK, anchor="start", weight=600)
    f.box(650, 100, 220, 210, "", kind="plain")
    f.text(760, 130, "拟合结果", size=14, weight=700)
    f.text(760, 162, "N_opt ∝ C^0.5", size=14, mono=True, color=ACCENT)
    f.text(760, 188, "D_opt ∝ C^0.5", size=14, mono=True, color=ACCENT)
    f.text(760, 222, "≈ 20 token / 参数", size=13, weight=600)
    f.text(760, 254, "Kaplan 给的是 N ∝ C^0.73：", size=12.5, color=MUTED)
    f.text(760, 276, "模型应长得比数据快", size=12.5, color=MUTED)
    return f


def overtrain():
    f = Fig(900, 330, "token/参数比", "Chinchilla 最优约 20，而 Llama 系列远超这一比例")
    f.heading("为什么都在“过训练”：token / 参数 比", "推理成本只看 N，多花训练算力换一个更小的同等模型更划算")
    data = [("Chinchilla-70B", 20), ("Llama 1-7B", 143), ("Llama 2-7B", 286), ("Llama 3-8B", 1875), ("Qwen3-0.6B", 60000)]
    X, Y, W, H = 220, 95, 600, 200
    for i, (name, v) in enumerate(data):
        y = Y + i * 40
        w = W * math.log10(v) / math.log10(60000)
        f.text(X - 12, y + 22, name, size=13, anchor="end", weight=600)
        f.rect(X, y + 6, w, 24, fill=GREEN if i == 0 else ACCENT, stroke="none", rx=5)
        f.text(X + w + 8, y + 23, f"{v:,}", size=12.5, anchor="start", color=INK, weight=600)
    f.text(X, Y + 222, "横轴为对数刻度；Qwen3-0.6B 按约 36T token 估算", size=12, color=MUTED, anchor="start")
    return f


def lr_schedules():
    f = Fig(900, 340, "学习率调度对比", "cosine、WSD 与常数学习率加衰减分叉")
    f.heading("学习率调度：cosine vs WSD", "WSD 在任意时刻都能分叉出一个短衰减，得到一个“完成”的模型")
    X, Y, W, H = 80, 90, 760, 200
    f.axes(X, Y, W, H, xlabel="训练步数", ylabel="学习率")
    xr, yr = (0, 1), (0, 1.1)
    def cos(t):
        if t < 0.04:
            return t / 0.04
        p = (t - 0.04) / 0.96
        return 0.1 + 0.9 * 0.5 * (1 + math.cos(math.pi * p))
    def wsd(t):
        if t < 0.04:
            return t / 0.04
        if t < 0.85:
            return 1
        return 1 - 0.95 * (t - 0.85) / 0.15
    f.curve(cos, 0, 1, X, Y, W, H, xr, yr, color=BLUE, label="cosine（到峰值 10%）", lat=0.5)
    f.curve(wsd, 0, 1, X, Y, W, H, xr, yr, color=PINK, label="WSD", lat=0.6)
    for start in (0.45,):
        f.curve(lambda t, s=start: 1 - 0.95 * (t - s) / 0.15, start, start + 0.15, X, Y, W, H, xr, yr, color=PINK, dash="5 4", sw=1.8)
        f.text(X + W * (start + 0.16), Y + H - 12, "中途分叉衰减", size=12, color=PINK, anchor="start")
    f.brace(X + W * 0.85, X + W, Y - 6, "decay：换高质量数据退火", color=PINK, up=True)
    return f


def adam_memory():
    f = Fig(900, 290, "混合精度 Adam 训练每参数显存", "BF16 权重 2 字节、梯度 2 字节、FP32 主权重 4 字节、m 与 v 各 4 字节，共 16 字节")
    f.heading("混合精度 AdamW：每个参数 16 字节（不含激活）", "7B 模型光是这些就要 112 GB，这是 ZeRO / FSDP 要切分的东西")
    parts = [("BF16 权重", 2, BLUE), ("BF16 梯度", 2, BLUE), ("FP32 主权重", 4, AMBER), ("Adam m", 4, ACCENT), ("Adam v", 4, ACCENT)]
    x = 60
    for name, b, c in parts:
        w = 780 * b / 16
        f.rect(x, 110, w, 60, fill=c, stroke=WHITE, sw=3, rx=8)
        f.text(x + w / 2, 136, name, size=13, color=WHITE, weight=700)
        f.text(x + w / 2, 157, f"{b} B", size=12.5, color=WHITE)
        x += w
    f.brace(60 + 780 * 8 / 16, 840, 180, "优化器状态 12 B：ZeRO-1 切这部分", color=ACCENT)
    f.text(450, 250, "Adafactor 把 v 分解成行、列两个向量；8-bit Adam 把 m、v 量化到 1 字节；Lion 只存 m", size=12.5, color=MUTED)
    return f


def loss_spike():
    f = Fig(900, 340, "loss spike 与回滚", "训练 loss 曲线中出现尖峰，处理方式是回滚到尖峰前的 checkpoint 并跳过附近的数据批次")
    f.heading("loss spike 的标准处置：回滚 + 跳过数据", "PaLM 报告：从尖峰前约 100 步重启，跳过 200–500 个 batch，尖峰通常不再出现")
    X, Y, W, H = 80, 90, 760, 200
    f.axes(X, Y, W, H, xlabel="步数", ylabel="loss")
    xr, yr = (0, 1), (0, 1)
    def base(t):
        return 0.25 + 0.6 * math.exp(-3.2 * t)
    def spiky(t):
        b = base(t)
        if 0.52 < t < 0.62:
            return b + 0.5 * math.exp(-((t - 0.555) / 0.018) ** 2)
        return b + 0.012 * math.sin(t * 160)
    f.curve(spiky, 0, 0.62, X, Y, W, H, xr, yr, color=PINK, n=400)
    f.curve(lambda t: base(t) + 0.012 * math.sin(t * 160 + 1), 0.5, 1, X, Y, W, H, xr, yr, color=GREEN, n=300, dash=None)
    px = X + W * 0.5
    f.line(px, Y + 10, px, Y + H, color=MUTED, dash="4 4")
    f.text(px - 6, Y + 24, "回滚到这个 checkpoint", size=12.5, color=MUTED, anchor="end")
    f.text(X + W * 0.57, Y + 40, "尖峰", size=13, color=PINK, weight=700, anchor="start")
    f.text(X + W * 0.75, Y + H - 70, "跳过尖峰附近的数据后继续", size=12.5, color=GREEN, anchor="start")
    return f


def stability_monitor():
    f = Fig(900, 330, "训练稳定性监控指标", "loss、梯度范数、更新参数比、注意力 logits 最大值的典型异常前兆")
    f.heading("尖峰之前往往有前兆：要同时盯这几条曲线", "示意：grad norm 和 max attention logit 通常先于 loss 出问题")
    panels = [("grad norm", PINK, lambda t: 0.25 + (0.6 * math.exp(-((t - 0.72) / 0.05) ** 2)) + 0.03 * math.sin(t * 90)),
              ("max attn logit", AMBER, lambda t: 0.2 + 0.55 * t ** 3),
              ("update / param", BLUE, lambda t: 0.45 + 0.03 * math.sin(t * 70)),
              ("attention 熵", GREEN, lambda t: 0.8 - 0.5 * t ** 3)]
    for k, (name, c, fn) in enumerate(panels):
        x0 = 40 + (k % 2) * 430
        y0 = 90 + (k // 2) * 120
        f.rect(x0, y0, 400, 100, fill=SOFT, stroke="none", rx=10)
        f.text(x0 + 14, y0 + 22, name, size=13, anchor="start", weight=700, color=c)
        f.curve(fn, 0, 1, x0 + 14, y0 + 30, 370, 62, (0, 1), (0, 1), color=c, sw=2, n=200)
    return f


def moe_router():
    f = Fig(900, 400, "MoE 层的路由", "每个 token 经路由器打分，选 top-k 个路由专家，加上共享专家，输出按门控权重加权求和")
    f.heading("MoE 层：router 选 top-k 个专家，加权求和", "DeepSeekMoE 风格：1 个共享专家每个 token 必过，路由专家细粒度、选多个")
    f.box(40, 190, 90, 50, "token h", kind="gray")
    f.arrow(130, 215, 190, 215)
    f.box(190, 185, 120, 60, "Router", kind="ink", sub="h·W_r → 打分")
    scores = [0.05, 0.31, 0.02, 0.08, 0.27, 0.04, 0.19, 0.04]
    top = sorted(range(8), key=lambda i: -scores[i])[:3]
    f.box(400, 90, 130, 44, "共享专家", kind="green", size=13.5)
    for i in range(8):
        y = 150 + i * 28
        on = i in top
        f.box(400, y, 130, 24, f"E{i + 1}  {scores[i]:.2f}", kind="accent" if on else "gray", size=12, weight=600 if on else 400, rx=5)
        if on:
            f.arrow(310, 215, 398, y + 12, color=ACCENT, sw=1.4)
            f.arrow(530, y + 12, 640, 215, color=ACCENT, sw=1.4)
    f.arrow(130, 205, 398, 112, color=GREEN, sw=1.4)
    f.arrow(530, 112, 640, 205, color=GREEN, sw=1.4)
    f.circle(660, 215, 18, fill=WHITE, stroke=INK, label="Σ", size=16)
    f.arrow(678, 215, 720, 215)
    f.box(720, 180, 150, 70, "y", kind="plain", sub="shared + Σ gᵢ·Eᵢ(h)")
    f.text(465, 390, "top-3：E2、E5、E7；门控权重 g = 归一化后的分数", size=12.5, color=MUTED)
    return f


def moe_balance():
    f = Fig(900, 340, "无辅助损失负载均衡", "每个专家一个偏置，只影响 top-k 选择不影响门控权重；过载的专家偏置下调")
    f.heading("DeepSeek-V3 的无辅助损失均衡：用偏置调路由", "选专家用 s + b，加权用 s；每步后：过载 b −= γ，欠载 b += γ")
    loads0 = [2.2, 0.4, 1.6, 0.5, 1.3, 0.3, 1.1, 0.6]
    loads1 = [1.1, 0.9, 1.05, 0.95, 1.0, 0.92, 1.05, 1.0]
    for k, (title, loads) in enumerate([("调整前：负载不均", loads0), ("偏置调整若干步后", loads1)]):
        x0 = 60 + k * 420
        f.text(x0 + 170, 100, title, size=14.5, weight=700)
        cols = [PINK if v > 1.2 else (BLUE if v < 0.8 else GREEN) for v in loads]
        f.bars(x0, 115, 340, 160, loads, labels=[f"E{i + 1}" for i in range(8)], colors=cols, vmax=2.4)
        yl = 115 + 160 - 160 * 1 / 2.4
        f.line(x0, yl, x0 + 340, yl, color=MUTED, dash="4 4")
        f.text(x0 + 345, yl + 4, "均值", size=11.5, color=MUTED, anchor="start")
    f.text(450, 325, "红 = 过载（偏置下调）；蓝 = 欠载（偏置上调）；偏置不进入损失，不干扰主任务梯度", size=12.5, color=MUTED)
    return f


def longctx_stages():
    f = Fig(900, 300, "长上下文分阶段扩展", "主体预训练之后，逐级把序列长度从 8K 拉到 128K，每级调整 RoPE base 并混合短数据")
    f.heading("长上下文继续训练：逐级加长", "每一级：调 RoPE base（ABF / YaRN）→ 长数据上采样 + 保留短数据 → 小学习率训练几十亿 token")
    stages = [("主体预训练", "4K–8K", "~15T token", "gray"), ("阶段 1", "32K", "base ↑", "blue"), ("阶段 2", "64K", "", "accent"), ("阶段 3", "128K", "≈ 数十 B token 合计", "pink")]
    for i, (name, L, note, kind) in enumerate(stages):
        x = 50 + i * 210
        h = 40 + i * 30
        f.box(x, 250 - h, 180, h, L, kind=kind, size=16)
        f.text(x + 90, 230 - h - 8, name, size=13, weight=700)
        if note:
            f.text(x + 90, 275, note, size=12, color=MUTED)
        if i < 3:
            f.arrow(x + 182, 235, x + 208, 235)
    return f


def ring_attention():
    f = Fig(900, 380, "Ring Attention 与 zigzag 切分", "序列切到 4 张卡，每张卡持有自己的 Q 块，KV 块沿环传递；因果 mask 下用 zigzag 切分让各卡计算量均衡")
    f.heading("Context Parallel：Ring Attention + zigzag 负载均衡", "左：KV 块沿环传 P−1 次，通信与计算重叠；右：因果注意力下的切法")
    cx, cy, R = 210, 230, 105
    for i in range(4):
        a = -math.pi / 2 + i * math.pi / 2
        x, y = cx + R * math.cos(a), cy + R * math.sin(a)
        f.box(x - 48, y - 26, 96, 52, f"GPU{i}", kind="blue", sub=f"Q{i} · KV→", size=13)
        a2 = a + math.pi / 2
        f.path_arrow([(cx + (R - 8) * math.cos(a + 0.45), cy + (R - 8) * math.sin(a + 0.45)),
                      (cx + (R + 30) * math.cos(a + math.pi / 4), cy + (R + 30) * math.sin(a + math.pi / 4)),
                      (cx + (R - 8) * math.cos(a2 - 0.45), cy + (R - 8) * math.sin(a2 - 0.45))], color=ACCENT, curved=True)
    f.text(cx, cy + 5, "KV 环形传递", size=12.5, color=ACCENT, weight=600)
    for k, (title, assign) in enumerate([("顺序切分：GPU3 活最多", [0, 0, 1, 1, 2, 2, 3, 3]),
                                          ("zigzag：块 i 与 2P−1−i 配对", [0, 1, 2, 3, 3, 2, 1, 0])]):
        x0 = 470 + k * 210
        f.text(x0 + 85, 105, title, size=12.5, weight=700)
        cols = [BLUE, AMBER, GREEN, PINK]
        f.grid(x0, 118, 8, 8, 19, lambda i, j, a=assign: (cols[a[i]] if j <= i else GRAY_SOFT), gap=2)
    f.text(680, 310, "行 = Q 块（按归属 GPU 着色），因果下三角", size=12, color=MUTED)
    f.text(680, 332, "zigzag 让每张卡的有效格子数相同", size=12, color=MUTED)
    return f


def niah():
    f = Fig(900, 330, "大海捞针热力图", "横轴上下文长度，纵轴针插入深度；示意一个有效长度约 64K 的模型")
    f.heading("NIAH 热力图：全绿≠真的会用长上下文", "示意：字面检索在 64K 内全对；RULER 的多跳、聚合任务会更早掉分")
    lens = ["4K", "8K", "16K", "32K", "64K", "96K", "128K"]
    depths = ["0%", "25%", "50%", "75%", "100%"]
    def c(i, j):
        if j <= 4:
            return GREEN
        if j == 5:
            return [GREEN, AMBER, "#e9a23b", AMBER, GREEN][i]
        return [AMBER, PINK, PINK, "#e9a23b", GREEN][i]
    f.grid(160, 95, 5, 7, 38, c, gap=4)
    for j, s in enumerate(lens):
        f.text(160 + j * 42 + 19, 315, s, size=12, color=MUTED)
    for i, s in enumerate(depths):
        f.text(150, 95 + i * 42 + 24, s, size=12, color=MUTED, anchor="end")
    f.text(70, 85, "针的深度", size=12, color=MUTED, anchor="start")
    f.box(500, 100, 370, 190, "", kind="plain")
    f.text(685, 130, "长上下文评测的层次", size=14, weight=700)
    for i, (c2, s) in enumerate([(GREEN, "NIAH：单针字面检索，最容易饱和"), (AMBER, "RULER：多针、多跳、聚合 → 有效长度"),
                                 (BLUE, "LongBench / HELMET：真实长文任务"), (PINK, "回归：短文本基准不能掉")]):
        f.rect(520, 152 + i * 32, 12, 12, fill=c2, stroke="none", rx=2)
        f.text(542, 163 + i * 32, s, size=12.5, anchor="start")
    return f


def cpt_tradeoff():
    f = Fig(900, 330, "领域继续预训练的回放比例", "回放比例越高，通用能力遗忘越少，但领域提升变慢")
    f.heading("CPT 的核心权衡：回放多少通用数据", "示意曲线：横轴是通用数据回放比例，两条线分别是领域收益与通用能力保持")
    X, Y, W, H = 90, 90, 520, 200
    f.axes(X, Y, W, H, xlabel="通用数据回放比例", xticks=[(X, "0"), (X + W * 0.2, "10%"), (X + W * 0.6, "30%"), (X + W, "50%")])
    f.rect(X + W * 0.2, Y, W * 0.4, H, fill=GREEN_SOFT, stroke="none", rx=4)
    f.text(X + W * 0.4, Y + 16, "常见区间", size=12.5, color=GREEN, weight=600)
    f.curve(lambda t: 0.9 - 0.45 * t ** 1.4, 0, 1, X, Y, W, H, (0, 1), (0, 1), color=ACCENT, label="领域提升", lat=0.75)
    f.curve(lambda t: 0.25 + 0.65 * (1 - math.exp(-5 * t)), 0, 1, X, Y, W, H, (0, 1), (0, 1), color=PINK, label="通用能力保持", lat=0.06)
    f.box(650, 100, 220, 190, "", kind="plain")
    f.text(760, 130, "另外两个旋钮", size=14, weight=700)
    f.text(760, 162, "学习率峰值：", size=12.5, weight=600)
    f.text(760, 184, "越大学得越快、忘得越多", size=12.5, color=MUTED)
    f.text(760, 218, "重新 warmup：", size=12.5, weight=600)
    f.text(760, 240, "从已衰减的 checkpoint 起步", size=12.5, color=MUTED)
    f.text(760, 260, "要先爬回一个较小峰值", size=12.5, color=MUTED)
    return f


def anneal():
    f = Fig(900, 330, "退火实验评估数据源", "在一个 checkpoint 上用短的学习率衰减阶段分别混入候选数据，比较下游指标")
    f.heading("退火实验：便宜地测一个数据源值不值得用", "同一个中途 checkpoint，分别做短衰减（如 40B token），对照组只用原配比")
    X, Y, W, H = 80, 90, 500, 200
    f.axes(X, Y, W, H, xlabel="训练 token", ylabel="下游分数")
    f.curve(lambda t: 0.2 + 0.4 * t, 0, 0.7, X, Y, W, H, (0, 1), (0, 1), color=MUTED)
    f.curve(lambda t: 0.48 + 0.25 * (t - 0.7) / 0.3, 0.7, 1, X, Y, W, H, (0, 1), (0, 1), color=GREEN)
    f.curve(lambda t: 0.48 + 0.12 * (t - 0.7) / 0.3, 0.7, 1, X, Y, W, H, (0, 1), (0, 1), color=BLUE)
    f.line(X + W * 0.7, Y, X + W * 0.7, Y + H, color=MUTED, dash="4 4")
    f.text(X + W * 0.7 - 6, Y + 14, "分叉点", size=12.5, color=MUTED, anchor="end")
    f.legend(X + 20, Y + 10, [(GREEN, "退火时混入候选数据（如数学）"), (BLUE, "对照：原配比退火")])
    f.box(650, 110, 220, 160, "", kind="green")
    f.text(760, 140, "Llama 3 报告", size=14, weight=700)
    f.text(760, 170, "8B 模型退火阶段加入", size=12.5)
    f.text(760, 192, "高质量数学数据：", size=12.5)
    f.text(760, 214, "GSM8K +24.0，MATH +6.4", size=13, weight=700, color=GREEN)
    f.text(760, 244, "（405B 上收益可忽略）", size=12, color=MUTED)
    return f


def mtp():
    f = Fig(900, 360, "DeepSeek-V3 的顺序多 token 预测", "主模型预测 t+1，MTP 模块 1 用主模型表示和 t+1 的 embedding 预测 t+2，模块之间共享 embedding 与输出头")
    f.heading("DeepSeek-V3 的 MTP：串行模块，保持因果链", "每个模块 = 投影（拼接上一层表示与下一个 token 的 embedding）+ 1 个 Transformer block，共享 Emb 与 Head")
    cols = [("主模型", "预测 t+1", "accent"), ("MTP 模块 1", "预测 t+2", "pink"), ("MTP 模块 2", "预测 t+3", "pink")]
    for k, (name, tgt, kind) in enumerate(cols):
        x = 70 + k * 270
        f.box(x, 260, 200, 40, f"Emb（共享）", kind="gray", size=13)
        f.box(x, 175, 200, 60, name, kind=kind, sub="L 层" if k == 0 else "Proj + 1 block")
        f.box(x, 95, 200, 40, f"Head（共享）→ {tgt}", kind="gray", size=13)
        f.arrow(x + 100, 258, x + 100, 237)
        f.arrow(x + 100, 175, x + 100, 137)
        f.text(x + 100, 325, ["输入 t₁…t_i", "输入 t₂…t_{i+1}", "输入 t₃…t_{i+2}"][k], size=12.5, color=MUTED)
        if k < 2:
            f.arrow(x + 200, 205, x + 270, 205, color=PINK, label="h", loff=(0, -8))
    return f


def eval_formats():
    f = Fig(900, 330, "小模型评测的两种格式", "选择题格式要求模型输出字母，cloze 格式比较各选项文本的似然")
    f.heading("小模型评测：MC 格式 vs cloze（似然）格式", "预训练早期的小模型还不会“答 A/B/C/D”，用 cloze 格式才能看到信号")
    f.box(40, 95, 400, 200, "", kind="plain")
    f.text(240, 122, "MC 格式", size=14.5, weight=700)
    f.text(60, 155, "问：水在标准气压下的沸点是？", size=12.5, anchor="start")
    f.text(60, 178, "A. 90°C  B. 100°C  C. 110°C  D. 120°C", size=12.5, anchor="start")
    f.text(60, 201, "答：", size=12.5, anchor="start")
    f.text(60, 236, "比较 P(“A”)、P(“B”)… 四个字母的概率", size=12.5, anchor="start", color=MUTED)
    f.text(60, 262, "小模型在这里接近随机 25%", size=12.5, anchor="start", color=PINK)
    f.box(460, 95, 400, 200, "", kind="plain")
    f.text(660, 122, "Cloze 格式", size=14.5, weight=700)
    f.text(480, 155, "问：水在标准气压下的沸点是？ 答：", size=12.5, anchor="start")
    for i, (s, v) in enumerate([("90°C", 0.12), ("100°C", 0.61), ("110°C", 0.15), ("120°C", 0.12)]):
        f.text(480, 184 + i * 22, s, size=12.5, anchor="start")
        f.rect(545, 174 + i * 22, 220 * v, 13, fill=GREEN if i == 1 else GRAY_SOFT, stroke="none", rx=3)
    f.text(480, 280, "比较续写每个选项文本的（长度归一化）似然", size=12.5, anchor="start", color=MUTED)
    return f


def scaling_extrapolate():
    f = Fig(900, 330, "用小模型外推大模型 loss", "对数坐标下小规模实验的 loss 与算力近似一条直线，外推到目标规模")
    f.heading("用 scaling law 做决策：先在小规模拟合，再外推", "两种配方在小规模上的斜率不同 → 预测谁在大规模上赢；外推越远误差越大")
    X, Y, W, H = 90, 90, 620, 200
    f.axes(X, Y, W, H, xlabel="训练算力 C（对数）", ylabel="loss（对数）")
    for (a, b, c, name) in [(0.85, 0.55, ACCENT, "配方 A"), (0.78, 0.42, PINK, "配方 B")]:
        f.curve(lambda t, a=a, b=b: a - b * t, 0, 0.55, X, Y, W, H, (0, 1), (0, 1), color=c, sw=2.4)
        f.curve(lambda t, a=a, b=b: a - b * t, 0.55, 1, X, Y, W, H, (0, 1), (0, 1), color=c, sw=1.8, dash="6 5", label=name, lat=0.97)
        for t in (0.1, 0.25, 0.4, 0.55):
            f.circle(X + W * t, Y + H - H * (a - b * t), 4.5, fill=c, stroke=c)
    f.rect(X + W * 0.55, Y, W * 0.45, H, fill=SOFT, stroke="none", rx=4, opacity=0.6)
    f.text(X + W * 0.78, Y + 18, "外推区（只有预测）", size=12.5, color=MUTED)
    f.text(X + W * 0.28, Y + H - 12, "小规模实验点", size=12.5, color=MUTED)
    return f


FIGS = {
    "data-pipeline": data_pipeline,
    "minhash": minhash,
    "lsh-curve": lsh_curve,
    "mixing-phases": mixing_phases,
    "packing": packing,
    "isoflop": isoflop,
    "overtrain": overtrain,
    "lr-schedules": lr_schedules,
    "adam-memory": adam_memory,
    "loss-spike": loss_spike,
    "stability-monitor": stability_monitor,
    "moe-router": moe_router,
    "moe-balance": moe_balance,
    "longctx-stages": longctx_stages,
    "ring-attention": ring_attention,
    "niah": niah,
    "cpt-tradeoff": cpt_tradeoff,
    "anneal": anneal,
    "mtp": mtp,
    "eval-formats": eval_formats,
    "scaling-extrapolate": scaling_extrapolate,
}
