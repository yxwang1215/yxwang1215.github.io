"""Generate the illustrated figures for /interview/ as standalone SVG files.

Usage: python3 _tools/interview_figures.py      -> writes images/interview/*.svg
All figures share one palette and a few drawing helpers, so they read as one set.
"""
import math
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parents[1] / 'images' / 'interview'

INK, MUTED, LINE, SOFT = '#20232b', '#6e7380', '#d9dbe3', '#f6f7f9'
PURPLE, PURPLE_S = '#6657c8', '#eeecff'
GREEN, GREEN_S = '#23835a', '#e3f4ea'
PINK, PINK_S = '#d6456b', '#fde9ee'
AMBER, AMBER_S = '#b7791f', '#fdf1d8'
BLUE, BLUE_S = '#2f6ea8', '#e4eef8'
GREY_S = '#eceef2'
FONT = "'PingFang SC','Noto Sans CJK SC','Microsoft YaHei','Helvetica Neue',Arial,sans-serif"
MONO = "'JetBrains Mono',Menlo,Consolas,monospace"


class Fig:
    def __init__(self, w, h, title, desc):
        self.w, self.h, self.title, self.desc = w, h, title, desc
        self.parts = []

    def add(self, s):
        self.parts.append(s)

    def text(self, x, y, s, size=18, color=INK, anchor='middle', weight=400, mono=False, italic=False):
        lines = str(s).split('\n')
        fam = MONO if mono else FONT
        style = ' font-style="italic"' if italic else ''
        if len(lines) == 1:
            self.add(f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" text-anchor="{anchor}" font-weight="{weight}" font-family="{fam}"{style}>{escape(lines[0])}</text>')
            return
        lh = size * 1.3
        y0 = y - lh * (len(lines) - 1) / 2
        spans = ''.join(f'<tspan x="{x}" y="{y0 + i * lh:.1f}">{escape(l)}</tspan>' for i, l in enumerate(lines))
        self.add(f'<text font-size="{size}" fill="{color}" text-anchor="{anchor}" font-weight="{weight}" font-family="{fam}"{style}>{spans}</text>')

    def box(self, x, y, w, h, label='', fill=PURPLE_S, stroke=PURPLE, size=18, color=INK, weight=600, rx=10, dash=False, sw=2):
        d = ' stroke-dasharray="6 5"' if dash else ''
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')
        if label:
            self.text(x + w / 2, y + h / 2 + size * 0.35, label, size, color, weight=weight)

    def line(self, x1, y1, x2, y2, color=MUTED, width=2, dash=False):
        d = ' stroke-dasharray="6 5"' if dash else ''
        self.add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}"{d}/>')

    def arrow(self, x1, y1, x2, y2, color=MUTED, width=2, dash=False, head=9):
        ang = math.atan2(y2 - y1, x2 - x1)
        bx, by = x2 - head * math.cos(ang), y2 - head * math.sin(ang)
        self.line(x1, y1, bx, by, color, width, dash)
        p1 = (x2, y2)
        p2 = (bx + head * 0.55 * math.sin(ang), by - head * 0.55 * math.cos(ang))
        p3 = (bx - head * 0.55 * math.sin(ang), by + head * 0.55 * math.cos(ang))
        self.add(f'<polygon points="{p1[0]:.1f},{p1[1]:.1f} {p2[0]:.1f},{p2[1]:.1f} {p3[0]:.1f},{p3[1]:.1f}" fill="{color}"/>')

    def path(self, d, color=MUTED, width=2, fill='none', dash=False):
        ds = ' stroke-dasharray="6 5"' if dash else ''
        self.add(f'<path d="{d}" stroke="{color}" stroke-width="{width}" fill="{fill}"{ds} stroke-linecap="round" stroke-linejoin="round"/>')

    def circle(self, x, y, r, fill=PURPLE, stroke='none', sw=2):
        self.add(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>')

    def save(self, name):
        OUT.mkdir(parents=True, exist_ok=True)
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" role="img" aria-labelledby="t d">'
               f'<title id="t">{escape(self.title)}</title><desc id="d">{escape(self.desc)}</desc>'
               f'<rect width="{self.w}" height="{self.h}" fill="#ffffff"/>' + ''.join(self.parts) + '</svg>\n')
        (OUT / f'{name}.svg').write_text(svg, encoding='utf-8')
        return name


def polyline(points):
    return 'M' + ' L'.join(f'{x:.1f},{y:.1f}' for x, y in points)


# ---------------------------------------------------------------------------
# Foundations
# ---------------------------------------------------------------------------

def transformer_block():
    f = Fig(1000, 860, 'Decoder-only Transformer 结构', 'Llama 风格 decoder-only Transformer：词嵌入后经过 N 个 Pre-Norm block，每个 block 含 RMSNorm、带 RoPE 的因果自注意力、残差、RMSNorm、SwiGLU 前馈与残差，最后 RMSNorm 与 LM Head 输出下一个 token 的分布。')
    cx, bw = 330, 300
    x0 = cx - bw / 2
    f.box(x0, 770, bw, 50, '输入 token  [B, T]', SOFT, LINE)
    f.box(x0, 690, bw, 50, '词嵌入  [B, T, D]', BLUE_S, BLUE)
    f.arrow(cx, 770, cx, 742)
    # block
    f.box(x0 - 50, 170, bw + 100, 490, '', '#fbfaff', PURPLE, dash=True)
    f.text(x0 - 30, 200, '× N 层', 20, PURPLE, 'start', 700)
    f.arrow(cx, 690, cx, 612)
    ys = {'n1': 560, 'att': 470, 'add1': 420, 'n2': 340, 'ffn': 250, 'add2': 200}
    f.box(x0 + 30, ys['n1'], bw - 60, 48, 'RMSNorm', GREY_S, LINE)
    f.box(x0, ys['att'], bw, 60, '因果多头自注意力\n（Q、K 加 RoPE）', PURPLE_S, PURPLE, 17)
    f.circle(cx, ys['add1'], 16, '#fff', INK)
    f.text(cx, ys['add1'] + 7, '+', 24, INK, weight=700)
    f.box(x0 + 30, ys['n2'], bw - 60, 48, 'RMSNorm', GREY_S, LINE)
    f.box(x0, ys['ffn'], bw, 60, 'SwiGLU 前馈层\nW2(silu(W1x) ⊙ W3x)', GREEN_S, GREEN, 17)
    f.circle(cx, ys['add2'], 16, '#fff', INK)
    f.text(cx, ys['add2'] + 7, '+', 24, INK, weight=700)
    f.arrow(cx, 612, cx, ys['n1'] + 48)
    f.arrow(cx, ys['n1'], cx, ys['att'] + 60)
    f.arrow(cx, ys['att'], cx, ys['add1'] + 16)
    f.arrow(cx, ys['add1'] - 16, cx, ys['n2'] + 48)
    f.arrow(cx, ys['n2'], cx, ys['ffn'] + 60)
    f.arrow(cx, ys['ffn'], cx, ys['add2'] + 16)
    # residual paths
    f.path(f'M{cx},630 L{x0 - 25},630 L{x0 - 25},{ys["add1"]} L{cx - 16},{ys["add1"]}', PINK, 2.5)
    f.path(f'M{cx},{ys["add1"] - 30} L{x0 + bw + 25},{ys["add1"] - 30} L{x0 + bw + 25},{ys["add2"]} L{cx + 16},{ys["add2"]}', PINK, 2.5)
    f.text(x0 - 32, 520, '残差', 16, PINK, 'end', 600)
    f.text(x0 + bw + 32, 300, '残差', 16, PINK, 'start', 600)
    f.arrow(cx, ys['add2'] - 16, cx, 142)
    f.box(x0 + 30, 94, bw - 60, 46, 'Final RMSNorm', GREY_S, LINE)
    f.box(x0, 20, bw, 50, 'LM Head → softmax → 下一个 token', AMBER_S, AMBER, 17)
    f.arrow(cx, 94, cx, 72)
    # annotations
    ax = 600
    f.text(ax, 250, '每层参数量', 20, INK, 'start', 700)
    rows = [('注意力', 'W_Q W_K W_V W_O ≈ 4D²（MHA）', PURPLE),
            ('前馈层', 'W1 W3 W2 = 3·D·F，F ≈ 8D/3', GREEN),
            ('合计', '≈ 12D²；总参数 ≈ 12·L·D² + V·D', INK)]
    for i, (a, b, c) in enumerate(rows):
        f.text(ax, 290 + i * 38, a, 17, c, 'start', 700)
        f.text(ax + 70, 290 + i * 38, b, 16, MUTED, 'start')
    f.text(ax, 440, '为什么是 Pre-Norm', 20, INK, 'start', 700)
    f.text(ax, 500, '归一化放在子层之前，残差主干是一条\n不经过 Norm 的恒等通路，梯度可以\n直接回传到底层，深层训练更稳定。', 16, MUTED, 'start')
    f.text(ax, 600, '张量形状', 20, INK, 'start', 700)
    f.text(ax, 640, 'x: [B, T, D] → 注意力拆头 [B, H, T, D/H]\n→ 合并 [B, T, D] → logits [B, T, V]', 16, MUTED, 'start', mono=False)
    return f.save('transformer-block')


def attention_variants():
    f = Fig(1200, 520, 'MHA、GQA、MQA 与 MLA', '四种注意力的 KV 共享方式：MHA 每个 Query 头有自己的 K、V；GQA 每组 Query 头共享一组 KV；MQA 所有头共享一组 KV；MLA 把 KV 压缩成一个低秩 latent 缓存，计算时再上投影。')
    panels = [('MHA', 8, 8), ('GQA', 8, 2), ('MQA', 8, 1), ('MLA', 8, 0)]
    pw = 290
    for pi, (name, nq, nkv) in enumerate(panels):
        x0 = 20 + pi * pw
        f.text(x0 + pw / 2 - 10, 46, name, 26, INK, weight=800)
        qw, gap = 24, 7
        qx0 = x0 + (pw - 20 - nq * qw - (nq - 1) * gap) / 2
        qs = []
        for i in range(nq):
            x = qx0 + i * (qw + gap)
            f.box(x, 90, qw, 44, '', PURPLE_S, PURPLE, rx=5)
            qs.append(x + qw / 2)
        f.text(x0 + 6, 118, 'Q', 18, PURPLE, 'start', 700)
        if nkv:
            kws = []
            kvw = 24 if nkv == 8 else 46
            tot = nkv * kvw + (nkv - 1) * gap
            kx0 = x0 + (pw - 20 - tot) / 2
            for j in range(nkv):
                x = kx0 + j * (kvw + gap)
                f.box(x, 250, kvw, 44, '', GREEN_S, GREEN, rx=5)
                f.box(x, 304, kvw, 44, '', AMBER_S, AMBER, rx=5)
                kws.append(x + kvw / 2)
            for i, qxc in enumerate(qs):
                j = i * nkv // nq
                f.line(qxc, 134, kws[j], 250, '#b9b3e6', 1.6)
            f.text(x0 + 6, 278, 'K', 18, GREEN, 'start', 700)
            f.text(x0 + 6, 332, 'V', 18, AMBER, 'start', 700)
            cache = {8: '2·H·d', 2: '2·G·d', 1: '2·d'}[nkv]
            ratio = {8: '基准', 2: 'H/G 倍缩小', 1: 'H 倍缩小'}[nkv]
            f.text(x0 + pw / 2 - 10, 400, f'每 token 每层缓存 {cache}', 17, INK, weight=600)
            f.text(x0 + pw / 2 - 10, 428, ratio, 16, MUTED)
        else:
            cxm = x0 + pw / 2 - 10
            f.box(cxm - 70, 200, 140, 40, '上投影 W_UK / W_UV', SOFT, LINE, 14, MUTED, 500)
            for qxc in qs:
                f.line(qxc, 134, cxm, 200, '#b9b3e6', 1.6)
            f.box(cxm - 60, 280, 120, 44, '潜向量 c_KV', PINK_S, PINK, 16)
            f.box(cxm + 70, 280, 60, 44, 'k_R', GREY_S, MUTED, 15)
            f.arrow(cxm, 280, cxm, 242)
            f.text(cxm, 400, '只缓存 c_KV + 共享 RoPE key', 17, INK, weight=600)
            f.text(cxm, 428, '（d_c + d_R），推理时矩阵吸收', 16, MUTED)
    f.text(600, 490, 'H：Query 头数，G：KV 组数，d：每头维度。GQA 在 G=1 时退化为 MQA，在 G=H 时退化为 MHA。', 16, MUTED)
    return f.save('attention-variants')


def rope():
    f = Fig(1180, 470, 'RoPE 旋转位置编码', '左：把 q、k 的每两维看成一个二维向量，位置 m 处旋转 mθ，内积只依赖相对位置 m−n。右：不同维度对的旋转频率从高到低，长度外推方法主要调整低频部分。')
    cx, cy, r = 220, 250, 150
    f.circle(cx, cy, r, 'none', LINE, 2)
    f.line(cx - r - 20, cy, cx + r + 20, cy, LINE, 1.5)
    f.line(cx, cy + r + 20, cx, cy - r - 20, LINE, 1.5)
    a1, a2 = math.radians(25), math.radians(80)
    qx, qy = cx + r * math.cos(a2), cy - r * math.sin(a2)
    kx, ky = cx + r * math.cos(a1), cy - r * math.sin(a1)
    f.arrow(cx, cy, qx, qy, PURPLE, 3)
    f.arrow(cx, cy, kx, ky, GREEN, 3)
    f.path(f'M{cx + 55 * math.cos(a1):.1f},{cy - 55 * math.sin(a1):.1f} A55,55 0 0,0 {cx + 55 * math.cos(a2):.1f},{cy - 55 * math.sin(a2):.1f}', PINK, 2.5)
    f.text(qx + 10, qy - 8, 'R(mθ)·q', 18, PURPLE, 'start', 700)
    f.text(kx + 12, ky, 'R(nθ)·k', 18, GREEN, 'start', 700)
    f.text(cx + 78, cy - 70, '(m−n)θ', 17, PINK, 'start', 700)
    f.text(cx, 440, '⟨R(mθ)q, R(nθ)k⟩ = ⟨q, R((n−m)θ)k⟩：只依赖相对位置', 16, INK)
    # frequency bands
    x0, y0 = 520, 90
    f.text(x0, 60, '每对维度的频率 θ_j = base^(−2j/d)', 19, INK, 'start', 700)
    n = 8
    for j in range(n):
        y = y0 + j * 40
        f.text(x0, y + 24, f'j={j if j < 4 else ("…" if j == 4 else j * 8)}', 15, MUTED, 'start')
        period = 2 ** (j * 1.1)
        pts = [(x0 + 70 + t, y + 18 - 12 * math.sin(2 * math.pi * t / (14 * period))) for t in range(0, 300, 2)]
        f.path(polyline(pts), PURPLE if j < 3 else (MUTED if j < 5 else GREEN), 2)
    f.text(x0 + 390, y0 + 40, '高频：区分相邻位置\n训练中已转满很多圈', 15, PURPLE, 'start')
    f.text(x0 + 390, y0 + 270, '低频：编码远距离\n长度超出训练时角度没见过\n→ PI / NTK / YaRN 主要改这里', 15, GREEN, 'start')
    return f.save('rope')


def flash_attention():
    f = Fig(1240, 500, 'FlashAttention 分块计算', '左：标准注意力把 T×T 分数矩阵写回 HBM。右：FlashAttention 把 Q、K、V 切块，在 SRAM 中逐块计算，用 online softmax 维护每行的最大值 m 与分母 l，不物化完整矩阵。')
    f.text(250, 40, '标准实现：S、P 要写回 HBM', 20, INK, weight=700)
    f.box(60, 80, 380, 260, '', PINK_S, PINK, rx=6)
    f.text(250, 215, 'S = QKᵀ  (T × T)\n→ 写 HBM → 读回 softmax\n→ 写 P → 读回乘 V', 18, PINK, weight=600)
    f.text(250, 380, '显存 O(T²)，HBM 读写 O(T²)\n瓶颈是访存而不是算力', 17, MUTED)
    # right: tiles
    f.text(820, 40, 'FlashAttention：分块 + online softmax', 20, INK, weight=700)
    gx, gy, cell, n = 600, 80, 52, 5
    for i in range(n):
        for j in range(n):
            masked = j > i
            fill = '#f4f4f6' if masked else ('#fff' if not (i == 2 and j <= 2) else PURPLE_S)
            st = LINE if masked else PURPLE
            f.box(gx + j * cell, gy + i * cell, cell - 4, cell - 4, '', fill, st, rx=4, sw=1.5)
    f.box(gx + 1 * cell, gy + 2 * cell, cell - 4, cell - 4, '', '#cfc8fb', PURPLE, rx=4, sw=3)
    f.text(gx - 14, gy + 2 * cell + 30, 'Q 块 i', 15, PURPLE, 'end', 700)
    f.text(gx + 1 * cell + 24, gy - 10, 'K/V 块 j', 15, GREEN, 'middle', 700)
    f.arrow(gx + 10, gy + 2 * cell + 58, gx + 2 * cell + 40, gy + 2 * cell + 58, PURPLE, 2)
    f.text(gx + 130, gy + 5 * cell + 30, '因果 mask：右上角的块整块跳过', 15, MUTED)
    tx = 890
    f.text(tx, 110, '对每个 Q 块，在 SRAM 中循环 K/V 块：', 16, INK, 'start', 600)
    lines = ['s = Q_i K_jᵀ / √d', 'm_new = max(m, rowmax(s))', 'p = exp(s − m_new)',
             'l = l·e^(m−m_new) + rowsum(p)', 'O = O·e^(m−m_new) + p V_j', '最后 O / l 写回 HBM']
    for k, l in enumerate(lines):
        f.text(tx, 150 + k * 34, l, 15, INK if k < 5 else GREEN, 'start', 500, mono=k < 5)
    f.text(tx, 390, '计算量不变（反向还会重算）\nHBM 访存从 O(T²) 降到 O(T²d²/M)\nM 为 SRAM 大小', 15, MUTED, 'start')
    return f.save('flash-attention')


# ---------------------------------------------------------------------------
# Pretraining
# ---------------------------------------------------------------------------

def scaling_law():
    f = Fig(1100, 480, 'Scaling Law 与 Chinchilla 最优', '左：固定计算量 C 下，不同参数量的模型损失形成 U 形 isoFLOP 曲线，最低点给出最优模型大小。右：最优点连成直线，参数量 N 与 token 数 D 大致同比例增长，D 约为 20N。')
    x0, y0, W, H = 80, 60, 440, 330
    f.line(x0, y0 + H, x0 + W, y0 + H, INK, 2)
    f.line(x0, y0, x0, y0 + H, INK, 2)
    f.text(x0 + W / 2, y0 + H + 40, '模型参数量 N（对数）', 16, MUTED)
    f.text(x0 - 46, y0 + H / 2, '损失', 16, MUTED)
    cols = [PURPLE, BLUE, GREEN, AMBER]
    mins = []
    for k, c in enumerate(cols):
        cxv = 0.22 + k * 0.18
        base = 0.78 - k * 0.15
        pts = []
        for t in range(0, 101):
            u = t / 100
            yv = base + 1.6 * (u - cxv) ** 2
            if yv < 1.05:
                pts.append((x0 + u * W, y0 + H - (yv - 0.2) / 0.85 * H))
        f.path(polyline(pts), c, 2.5)
        mins.append((x0 + cxv * W, y0 + H - (base - 0.2) / 0.85 * H))
        f.text(pts[0][0] - 4, pts[0][1] + 16, ['C', '4C', '16C', '64C'][k], 14, c, 'end', 700)
    for (mx, my) in mins:
        f.circle(mx, my, 6, PINK)
    f.path(polyline(mins), PINK, 2, dash=True)
    f.text(x0 + W - 10, y0 + 22, '● 每条 isoFLOP 曲线的最优点', 15, PINK, 'end', 600)
    # right panel
    rx = 640
    f.text(rx, 70, '计算最优的分配', 20, INK, 'start', 700)
    items = [('C ≈ 6·N·D', '训练计算量（前向 2ND + 反向 4ND）'),
             ('N_opt ∝ C^0.5,  D_opt ∝ C^0.5', 'Chinchilla：参数与数据同比例增长'),
             ('D ≈ 20 · N', '例：70B 参数约需 1.4T token'),
             ('L(N,D) = E + A/N^α + B/D^β', '不可约损失 + 模型项 + 数据项')]
    for i, (a, b) in enumerate(items):
        f.text(rx, 120 + i * 72, a, 18, PURPLE, 'start', 700, mono=True)
        f.text(rx, 148 + i * 72, b, 15, MUTED, 'start')
    f.text(rx, 430, '实际训练常远超 20N（如 Llama 3 8B 用 15T token）：\n推理成本优先时，小模型多训更划算。', 15, INK, 'start')
    return f.save('scaling-law')


def lr_schedule():
    f = Fig(1000, 380, '学习率调度：Cosine 与 WSD', 'Cosine 调度在 warmup 后按余弦曲线衰减到最小值；WSD 调度在 warmup 后保持常数，只在最后一小段快速衰减，可以从稳定段任意位置分叉做退火。')
    x0, y0, W, H = 80, 40, 820, 270
    f.line(x0, y0 + H, x0 + W, y0 + H, INK, 2)
    f.line(x0, y0, x0, y0 + H, INK, 2)
    f.text(x0 + W / 2, y0 + H + 40, '训练步数', 16, MUTED)
    f.text(x0 - 40, y0 + H / 2, 'LR', 16, MUTED)
    wu = 0.06
    def Y(v): return y0 + H - v * (H - 20)
    cos = [(x0 + u / 100 * W, Y((u / 100) / wu if u / 100 < wu else 0.1 + 0.45 * (1 + math.cos(math.pi * (u / 100 - wu) / (1 - wu))))) for u in range(0, 101)]
    f.path(polyline(cos), PURPLE, 3)
    wsd = []
    for u in range(0, 101):
        t = u / 100
        v = t / wu if t < wu else (1.0 if t < 0.85 else 1.0 - 0.9 * (t - 0.85) / 0.15)
        wsd.append((x0 + t * W, Y(v)))
    f.path(polyline(wsd), GREEN, 3)
    br = [(x0 + t / 100 * W, Y(1.0 - 0.9 * (t / 100 - 0.5) / 0.12)) for t in range(50, 63)]
    f.path(polyline(br), GREEN, 2, dash=True)
    f.text(x0 + 0.5 * W + 6, Y(0.55), '从稳定段分叉退火\n可得到中间 checkpoint', 14, GREEN, 'start')
    f.text(x0 + 0.03 * W, Y(1.0) - 12, 'warmup', 14, MUTED, 'start')
    f.text(x0 + 0.32 * W, Y(0.72), 'Cosine', 18, PURPLE, 'start', 700)
    f.text(x0 + 0.66 * W, Y(1.0) - 12, 'WSD：稳定段（常数）', 18, GREEN, 'start', 700)
    f.text(x0 + 0.86 * W, Y(0.25), '衰减段\n（常配合\n数据退火）', 14, GREEN, 'start')
    return f.save('lr-schedule')


def moe():
    f = Fig(1100, 520, 'MoE 前馈层与 Top-k 路由', '每个 token 的隐状态经路由器打分，softmax 后选 top-k 个专家，专家输出按门控权重加权求和；共享专家对所有 token 都计算。负载均衡通过辅助损失或可调偏置实现。')
    f.box(40, 200, 150, 60, 'token 隐状态 h', BLUE_S, BLUE, 17)
    f.box(250, 190, 170, 80, '路由器\nsoftmax(h·W_g)', AMBER_S, AMBER, 17)
    f.arrow(190, 230, 248, 230)
    probs = [0.04, 0.31, 0.06, 0.03, 0.22, 0.05, 0.02, 0.07]
    top = {1, 4}
    ex0 = 520
    for i, p in enumerate(probs):
        y = 40 + i * 50
        on = i in top
        f.box(ex0, y, 150, 40, f'专家 E{i + 1}', GREEN_S if on else SOFT, GREEN if on else LINE, 16, INK if on else MUTED, 600 if on else 400)
        f.add(f'<rect x="{ex0 - 80}" y="{y + 12}" width="{p * 200:.1f}" height="16" rx="3" fill="{AMBER if on else "#e6d9bd"}"/>')
        f.text(ex0 - 88, y + 26, f'{p:.2f}', 13, AMBER if on else MUTED, 'end')
        if on:
            f.arrow(420, 230, ex0 - 2, y + 20, GREEN, 2.5)
    f.box(ex0, 460, 150, 40, '共享专家（所有 token）', PURPLE_S, PURPLE, 14)
    f.circle(820, 230, 26, '#fff', INK)
    f.text(820, 239, 'Σ', 24, INK, weight=700)
    for i in top:
        f.arrow(ex0 + 150, 60 + i * 50, 796, 225, GREEN, 2)
    f.arrow(ex0 + 150, 480, 800, 245, PURPLE, 2)
    f.text(735, 120, 'g₂ = .31/.53', 14, GREEN, 'start')
    f.text(735, 300, 'g₅ = .22/.53', 14, GREEN, 'start')
    f.arrow(846, 230, 900, 230)
    f.box(905, 200, 160, 60, '输出 y', BLUE_S, BLUE, 17)
    f.text(985, 320, '每个 token 只算 k 个专家：\n总参数大、激活参数小', 14, MUTED)
    f.text(985, 400, '负载均衡：辅助损失\nE·Σ f_e·P_e，或\n给专家加偏置（无辅助损失）', 14, MUTED)
    return f.save('moe')


# ---------------------------------------------------------------------------
# Post-training
# ---------------------------------------------------------------------------

def rlhf_pipeline():
    f = Fig(1150, 480, 'RLHF 三阶段与 PPO 中的四个模型', '第一步 SFT 得到初始策略；第二步用人类偏好对训练奖励模型；第三步用 PPO 优化策略，涉及 Actor、Critic、参考模型与奖励模型，奖励中扣除与参考模型的 KL。')
    f.box(30, 60, 230, 90, '① SFT\n示范数据上监督微调', BLUE_S, BLUE, 17)
    f.box(30, 200, 230, 90, '② 奖励模型\n偏好对 (y_w ≻ y_l)\nBradley–Terry 损失', AMBER_S, AMBER, 16)
    f.box(30, 350, 230, 70, '③ PPO 强化学习', PURPLE_S, PURPLE, 18)
    f.arrow(145, 150, 145, 198)
    f.arrow(145, 290, 145, 348)
    f.box(330, 30, 790, 430, '', '#fbfaff', PURPLE, dash=True)
    f.text(345, 60, 'PPO 一步', 18, PURPLE, 'start', 700)
    f.box(360, 90, 200, 70, 'Actor（策略 π_θ）\n训练', PURPLE_S, PURPLE, 16)
    f.box(360, 330, 200, 70, 'Critic（价值 V）\n训练', PURPLE_S, PURPLE, 16)
    f.box(880, 90, 210, 70, '参考模型 π_ref\n冻结', GREY_S, MUTED, 16)
    f.box(880, 330, 210, 70, '奖励模型 RM\n冻结', AMBER_S, AMBER, 16)
    f.box(620, 200, 200, 80, '回答 y\n逐 token logprob', SOFT, LINE, 16)
    f.arrow(460, 160, 640, 200, PURPLE)
    f.text(520, 196, '采样', 15, PURPLE)
    f.arrow(820, 215, 880, 145, MUTED)
    f.arrow(820, 265, 880, 345, MUTED)
    f.text(870, 196, 'KL 惩罚', 15, MUTED, 'end')
    f.text(870, 300, '序列奖励', 15, MUTED, 'end')
    f.arrow(640, 280, 470, 330, MUTED, dash=True)
    f.text(520, 300, 'GAE 优势', 15, MUTED)
    f.text(720, 430, 'r_t = −β·log(π_θ/π_ref)，最后一个 token 再加 RM 分数', 16, INK)
    f.text(720, 330, '损失 = −min(ρA, clip(ρ)A)\n+ c·(V − R)²', 15, INK)
    return f.save('rlhf-pipeline')


def ppo_vs_grpo():
    f = Fig(1150, 440, 'PPO 与 GRPO 的优势估计', '左：PPO 用 Critic 估计每个 token 的价值，通过 GAE 计算逐 token 优势。右：GRPO 对同一个 prompt 采样 G 个回答，用组内奖励的均值和标准差归一化得到每条回答的优势，不需要 Critic。')
    f.text(270, 40, 'PPO：Critic + GAE', 22, INK, weight=800)
    f.box(40, 80, 160, 50, 'prompt x', SOFT, LINE, 16)
    f.box(240, 80, 260, 50, '回答 y = y₁ … y_T', PURPLE_S, PURPLE, 16)
    f.arrow(200, 105, 238, 105)
    for t in range(6):
        x = 70 + t * 70
        f.box(x, 180, 56, 40, f'V{t + 1}', GREEN_S, GREEN, 15)
        f.box(x, 260, 56, 40, f'A{t + 1}', AMBER_S, AMBER, 15)
        f.arrow(x + 28, 220, x + 28, 258)
    f.text(270, 340, 'δ_t = r_t + γV_{t+1} − V_t\nA_t = δ_t + γλ·A_{t+1}', 16, INK, mono=True)
    f.text(270, 405, '需要训练一个与策略同规模的 Critic', 15, PINK)
    # GRPO
    gx = 620
    f.text(gx + 250, 40, 'GRPO：组内相对优势', 22, INK, weight=800)
    f.box(gx, 160, 130, 50, 'prompt x', SOFT, LINE, 16)
    rewards = [1, 0, 1, 1, 0, 0]
    mu = sum(rewards) / 6
    sd = (sum((r - mu) ** 2 for r in rewards) / 6) ** 0.5
    for i, r in enumerate(rewards):
        y = 70 + i * 48
        f.arrow(gx + 130, 185, gx + 178, y + 18, MUTED, 1.5)
        f.box(gx + 180, y, 110, 36, f'y{i + 1}', PURPLE_S, PURPLE, 15)
        f.box(gx + 310, y, 60, 36, f'r={r}', GREEN_S if r else PINK_S, GREEN if r else PINK, 15)
        a = (r - mu) / sd
        f.box(gx + 400, y, 100, 36, f'A={a:+.2f}', AMBER_S, AMBER, 15)
    f.text(gx + 250, 385, 'A_i = (r_i − mean(r)) / std(r)', 16, INK, mono=True)
    f.text(gx + 250, 415, '同一条回答的所有 token 共享 A_i；全对或全错的组 A=0，没有梯度', 14, PINK)
    return f.save('ppo-vs-grpo')


def kl_modes():
    f = Fig(1100, 380, '前向 KL 与反向 KL', '教师分布 p 是双峰。最小化前向 KL(p‖q) 的单峰学生会覆盖两个峰（mode covering），最小化反向 KL(q‖p) 的学生会锁定其中一个峰（mode seeking）。')
    def gauss(x, m, s): return math.exp(-0.5 * ((x - m) / s) ** 2)
    def panel(x0, title, student, col):
        W, H, y0 = 460, 230, 80
        f.text(x0 + W / 2, 45, title, 20, INK, weight=700)
        f.line(x0, y0 + H, x0 + W, y0 + H, INK, 1.5)
        p = [(x0 + u / 200 * W, y0 + H - 200 * (0.5 * gauss(u / 200, .28, .07) + 0.5 * gauss(u / 200, .72, .07))) for u in range(201)]
        q = [(x0 + u / 200 * W, y0 + H - 200 * student(u / 200)) for u in range(201)]
        f.path(polyline(p), INK, 2.5)
        f.path(polyline(q), col, 3, dash=False)
    panel(40, '前向 KL(p‖q)：mode covering', lambda x: 0.62 * gauss(x, .5, .2), PURPLE)
    panel(600, '反向 KL(q‖p)：mode seeking', lambda x: gauss(x, .28, .075), GREEN)
    f.text(270, 350, '学生把概率摊到两峰之间：生成时可能采到教师认为不可能的内容', 15, PURPLE)
    f.text(830, 350, '学生只学一个峰：输出更“确定”，但丢失多样性', 15, GREEN)
    f.text(70, 100, '— 教师 p', 15, INK, 'start', 600)
    return f.save('kl-modes')


# ---------------------------------------------------------------------------
# Infra
# ---------------------------------------------------------------------------

def zero_stages():
    f = Fig(1150, 470, 'ZeRO 各阶段每卡显存', '以 Ψ 参数、N=4 卡、混合精度 Adam 为例：参数 2Ψ、梯度 2Ψ、优化器状态 12Ψ 字节。ZeRO-1 切分优化器状态，ZeRO-2 再切梯度，ZeRO-3 再切参数。')
    rows = [('DDP', 1, 1, 1), ('ZeRO-1', 1, 1, 4), ('ZeRO-2', 1, 4, 4), ('ZeRO-3', 4, 4, 4)]
    scale = 34
    x0 = 160
    for r, (name, sp, sg, so) in enumerate(rows):
        y = 60 + r * 90
        f.text(x0 - 20, y + 34, name, 19, INK, 'end', 700)
        x = x0
        for val, div, col, colS, lab in [(2, sp, BLUE, BLUE_S, '参数'), (2, sg, AMBER, AMBER_S, '梯度'), (12, so, GREEN, GREEN_S, '优化器状态')]:
            w = val * scale / div
            f.box(x, y + 10, w, 40, lab if w > 60 else '', colS, col, 14, INK, 600, rx=4)
            x += w + 4
        total = 2 / sp + 2 / sg + 12 / so
        f.text(x + 14, y + 36, f'{total:g}Ψ 字节', 18, PINK, 'start', 700)
    f.text(575, 430, '通信量：DDP / ZeRO-1 / ZeRO-2 每步约 2Ψ（all-reduce 或 reduce-scatter + all-gather），ZeRO-3 约 3Ψ（前向、反向各 all-gather 一次参数）', 15, MUTED)
    f.text(940, 90, '7B 模型 × 64 卡', 16, INK, 'start', 700)
    f.text(940, 130, 'DDP：112 GB / 卡\nZeRO-3：1.75 GB / 卡\n（不含激活）', 15, MUTED, 'start')
    return f.save('zero-stages')


def tensor_parallel():
    f = Fig(1150, 430, 'Megatron 张量并行 MLP', 'MLP 的第一个矩阵 A 按列切分，每张卡独立计算 GeLU；第二个矩阵 B 按行切分，每张卡得到部分和，最后一次 all-reduce 求和。前向只需一次通信。')
    f.box(30, 175, 110, 70, 'X\n（复制）', BLUE_S, BLUE, 17)
    for g, y in enumerate([60, 260]):
        col = PURPLE if g == 0 else GREEN
        cs = PURPLE_S if g == 0 else GREEN_S
        f.text(210, y - 12, f'GPU {g}', 16, col, 'start', 700)
        f.box(210, y, 150, 90, f'A{g + 1}\n（列切）', cs, col, 17)
        f.box(400, y, 130, 90, f'GeLU\n→ Y{g + 1}', SOFT, LINE, 17)
        f.box(570, y, 150, 90, f'B{g + 1}\n（行切）', cs, col, 17)
        f.box(760, y, 130, 90, f'Z{g + 1}\n部分和', SOFT, LINE, 17)
        f.arrow(140, 210, 208, y + 45)
        f.arrow(360, y + 45, 398, y + 45)
        f.arrow(530, y + 45, 568, y + 45)
        f.arrow(720, y + 45, 758, y + 45)
        f.arrow(890, y + 45, 958, 210)
    f.box(960, 165, 160, 90, 'all-reduce\nZ = Z₁ + Z₂', PINK_S, PINK, 17)
    f.text(575, 400, 'GeLU 是逐元素非线性：列切后每卡可以独立计算，避免在 A 与 B 之间通信。注意力层按头切分同理。', 15, MUTED)
    return f.save('tensor-parallel')


def _pipeline(p, m, order_fn):
    """Simulate a pipeline schedule. Returns list of (stage, kind, micro, start, end)."""
    F_T, B_T = 1, 2
    orders = [order_fn(s) for s in range(p)]
    done = {}
    t_free = [0] * p
    idx = [0] * p
    out = []
    while any(idx[s] < len(orders[s]) for s in range(p)):
        progressed = False
        for s in range(p):
            if idx[s] >= len(orders[s]):
                continue
            kind, i = orders[s][idx[s]]
            dep = ('F', s - 1, i) if kind == 'F' and s > 0 else (('B', s + 1, i) if kind == 'B' and s < p - 1 else (('F', s, i) if kind == 'B' else None))
            if dep and dep not in done:
                continue
            st = max(t_free[s], done[dep] if dep else 0)
            en = st + (F_T if kind == 'F' else B_T)
            done[(kind, s, i)] = en
            t_free[s] = en
            out.append((s, kind, i, st, en))
            idx[s] += 1
            progressed = True
        if not progressed:
            raise RuntimeError('deadlock')
    return out


def pipeline():
    p, m = 4, 6
    gpipe = _pipeline(p, m, lambda s: [('F', i) for i in range(m)] + [('B', i) for i in range(m)])
    def ofb(s):
        warm = p - s - 1
        seq = [('F', i) for i in range(warm)]
        f_i, b_i = warm, 0
        while f_i < m:
            seq += [('F', f_i), ('B', b_i)]
            f_i += 1; b_i += 1
        seq += [('B', i) for i in range(b_i, m)]
        return seq
    one = _pipeline(p, m, ofb)
    f = Fig(1200, 520, '流水线并行：GPipe 与 1F1B', '4 个 stage、6 个 micro-batch，前向耗时 1、反向耗时 2。灰色为空闲气泡。GPipe 先做完所有前向再做反向，需要同时保存全部 micro-batch 的激活；1F1B 交替执行，气泡相同但激活显存只与 stage 数有关。')
    u = 30
    def draw(sched, y0, title):
        T = max(e for *_, e in sched)
        f.text(40, y0 - 18, title, 19, INK, 'start', 700)
        for s in range(p):
            f.text(70, y0 + s * 40 + 26, f'S{s}', 15, MUTED, 'end')
            f.box(80, y0 + s * 40, T * u, 34, '', '#f1f1f3', '#f1f1f3', rx=3, sw=0)
        for s, kind, i, st, en in sched:
            col, cs = (BLUE, BLUE_S) if kind == 'F' else (GREEN, GREEN_S)
            f.box(80 + st * u + 1, y0 + s * 40, (en - st) * u - 2, 34, f'{kind}{i + 1}', cs, col, 13, INK, 600, rx=3, sw=1.5)
        return T
    t1 = draw(gpipe, 60, 'GPipe（所有前向 → 所有反向）')
    t2 = draw(one, 300, '1F1B（预热后一前一后交替）')
    f.text(80 + t1 * u + 20, 140, f'总时长 {t1}', 16, PINK, 'start', 700)
    f.text(80 + t2 * u + 20, 380, f'总时长 {t2}', 16, PINK, 'start', 700)
    f.text(600, 500, '气泡率 ≈ (p−1)/(m+p−1)：增大 micro-batch 数 m、交错调度（virtual stage）或 Zero Bubble 拆分反向都能降低', 15, MUTED)
    return f.save('pipeline-1f1b')


def ring_allreduce():
    f = Fig(1100, 440, 'Ring All-Reduce', 'N 张卡连成环，数据切成 N 块。Reduce-Scatter 阶段 N−1 步后每张卡拥有一块的完整和；All-Gather 阶段再 N−1 步把每块传遍所有卡。每卡总发送量约 2(N−1)/N 倍数据量，与卡数基本无关。')
    cx, cy, R = 230, 220, 140
    for k in range(4):
        a = math.radians(90 - k * 90)
        x, y = cx + R * math.cos(a), cy - R * math.sin(a)
        f.circle(x, y, 40, PURPLE_S, PURPLE)
        f.text(x, y + 7, f'GPU{k}', 17, INK, weight=700)
        a2 = math.radians(90 - (k + 1) * 90)
        x2, y2 = cx + R * math.cos(a2), cy - R * math.sin(a2)
        mx, my = (x + x2) / 2, (y + y2) / 2
        dx, dy = x2 - x, y2 - y
        L = math.hypot(dx, dy)
        f.arrow(x + dx / L * 48 + (mx - cx) * 0.12, y + dy / L * 48 + (my - cy) * 0.12, x2 - dx / L * 48 + (mx - cx) * 0.12, y2 - dy / L * 48 + (my - cy) * 0.12, GREEN, 2.5)
    f.text(cx, 420, '每一步：向下一张卡发 1 块、从上一张卡收 1 块并累加', 15, MUTED)
    tx = 480
    f.text(tx, 60, '数据切成 4 块：a b c d', 18, INK, 'start', 700)
    stages = [('初始', ['a₀ b₀ c₀ d₀', 'a₁ b₁ c₁ d₁', 'a₂ b₂ c₂ d₂', 'a₃ b₃ c₃ d₃']),
              ('Reduce-Scatter 3 步后', ['b 的全和', 'c 的全和', 'd 的全和', 'a 的全和']),
              ('All-Gather 3 步后', ['a b c d 全和'] * 4)]
    for i, (name, cells) in enumerate(stages):
        y = 100 + i * 105
        f.text(tx, y, name, 16, PURPLE if i < 2 else GREEN, 'start', 700)
        for k, c in enumerate(cells):
            f.box(tx + k * 150, y + 12, 140, 44, c, SOFT if i == 0 else (AMBER_S if i == 1 else GREEN_S), LINE if i == 0 else (AMBER if i == 1 else GREEN), 14, INK, 500, rx=6)
    f.text(tx, 420, '每卡发送 2(N−1)·(n/N) 字节，带宽最优；延迟项 2(N−1)·α 随卡数线性增长', 15, INK, 'start')
    return f.save('ring-allreduce')


# ---------------------------------------------------------------------------
# Inference
# ---------------------------------------------------------------------------

def roofline():
    f = Fig(1100, 460, 'Roofline：Prefill 与 Decode', '横轴为算术强度（每字节访存对应的计算量），纵轴为可达算力。拐点左侧受带宽限制。Decode 在 batch 为 1 时算术强度约为 1，严重受带宽限制；增大 batch 向右移动；Prefill 一次处理很多 token，位于计算受限区。')
    x0, y0, W, H = 90, 50, 600, 330
    f.line(x0, y0 + H, x0 + W, y0 + H, INK, 2)
    f.line(x0, y0, x0, y0 + H, INK, 2)
    f.text(x0 + W / 2, y0 + H + 42, '算术强度 FLOPs / Byte（对数）', 16, MUTED)
    f.text(x0 - 50, y0 + H / 2, '算力', 16, MUTED)
    ridge = x0 + 0.62 * W
    f.path(f'M{x0},{y0 + H - 10} L{ridge},{y0 + 30} L{x0 + W},{y0 + 30}', PURPLE, 3)
    f.line(ridge, y0 + 30, ridge, y0 + H, LINE, 1.5, dash=True)
    f.text(ridge, y0 + 18, '拐点 ≈ 峰值算力 / 带宽（H100 约 300）', 14, PURPLE)
    f.text(x0 + 0.26 * W, y0 + 0.42 * H, '访存受限\n速度 ∝ 带宽', 15, MUTED)
    f.text(x0 + 0.82 * W, y0 + 110, '计算受限', 15, MUTED)
    pts = [(0.05, 'Decode, batch=1', PINK), (0.25, 'Decode, batch=32', AMBER), (0.45, 'Decode, batch=256', AMBER), (0.85, 'Prefill（上千 token）', GREEN)]
    for u, lab, c in pts:
        x = x0 + u * W
        y = (y0 + H - 10) - (u / 0.62) * (H - 40) if u < 0.62 else y0 + 30
        f.circle(x, y, 8, c)
        if u > 0.62:
            f.text(x, y + 30, lab, 14, c, 'middle', 700)
        else:
            f.text(x + 12, y + 22, lab, 14, c, 'start', 700)
    rx = 750
    f.text(rx, 80, 'Decode 每步要做的事', 18, INK, 'start', 700)
    f.text(rx, 150, '读一遍全部权重（70B FP16 = 140 GB）\n+ 读该 batch 的全部 KV cache\n只为每个请求算 1 个 token', 15, MUTED, 'start')
    f.text(rx, 250, '速度上限 ≈ 带宽 / 每步读取字节', 16, PINK, 'start', 700)
    f.text(rx, 320, '提高吞吐：增大 batch（摊薄权重读取）\n降低字节：量化权重与 KV、GQA/MLA\n一次多出 token：投机解码', 15, MUTED, 'start')
    return f.save('roofline')


def paged_attention():
    f = Fig(1150, 450, 'PagedAttention 与前缀共享', 'KV cache 按固定大小的块管理。每个请求的逻辑块通过块表映射到不连续的物理块，按需分配，碎片只发生在最后一个块。两个请求共享相同的前缀块，引用计数为 2，写时复制。')
    f.text(160, 40, '逻辑块（每块 4 个 token）', 18, INK, weight=700)
    reqs = [('请求 A', ['系统提示…', '…翻译成', '英文：今天', '天气很好'], PURPLE, PURPLE_S, [7, 1, 3, 8]),
            ('请求 B', ['系统提示…', '…翻译成', '英文：我爱', '机器学'], GREEN, GREEN_S, [7, 1, 5, 0])]
    for r, (name, blocks, col, cs, phys) in enumerate(reqs):
        y = 80 + r * 170
        f.text(40, y + 30, name, 17, col, 'start', 700)
        for i, b in enumerate(blocks):
            shared = i < 2
            f.box(40 + i * 75, y + 50, 70, 50, b, PINK_S if shared else cs, PINK if shared else col, 12, INK, 500, rx=6)
        f.text(360, y + 30, '块表', 16, MUTED, 'start', 700)
        for i, pb in enumerate(phys):
            f.box(360 + i * 48, y + 50, 44, 50, str(pb), SOFT, LINE, 16)
    f.text(800, 40, 'GPU 显存中的物理块', 18, INK, weight=700)
    usage = {7: ('A,B', PINK_S, PINK), 1: ('A,B', PINK_S, PINK), 3: ('A', PURPLE_S, PURPLE), 8: ('A', PURPLE_S, PURPLE), 5: ('B', GREEN_S, GREEN), 0: ('B', GREEN_S, GREEN)}
    for k in range(12):
        x = 620 + (k % 4) * 115
        y = 80 + (k // 4) * 90
        lab, cs, col = usage.get(k, ('空闲', '#fff', LINE))
        f.box(x, y, 105, 70, f'#{k}\n{lab}', cs, col, 15, INK if k in usage else MUTED, 600 if k in usage else 400, rx=6)
    f.text(575, 400, '粉色：共享前缀块，引用计数 2，前缀缓存命中后无需重算；新增 token 只写入最后一个块，写满再分配新块', 15, MUTED)
    return f.save('paged-attention')


def continuous_batching():
    f = Fig(1150, 440, '静态批处理与连续批处理', '每行是一个 batch 槽位，每列是一次 decode 迭代。静态批处理要等最长的请求结束才能换下一批，空出的槽位浪费。连续批处理在每次迭代结束时把完成的请求换成新请求。')
    lens = [3, 8, 5, 6]
    queue = [4, 3, 5, 2, 6, 3]
    u, h = 34, 34
    cols = [(PURPLE, PURPLE_S), (GREEN, GREEN_S), (AMBER, AMBER_S), (BLUE, BLUE_S), (PINK, PINK_S), ('#7a6a54', '#efe9e0'), ('#3d7d7a', '#dff0ee'), ('#8a5aa8', '#f1e6f8'), ('#5a6a8a', '#e6eaf2'), ('#9a5b2a', '#f6e8dc')]
    def draw_static(y0):
        f.text(40, y0 - 14, '静态批处理', 18, INK, 'start', 700)
        T = max(lens)
        for s, L in enumerate(lens):
            for t in range(16):
                if t < T:
                    on = t < L
                    c, cs = cols[s]
                    f.box(90 + t * u, y0 + s * (h + 6), u - 3, h, '', cs if on else '#f1f1f3', c if on else '#e4e4e8', rx=3, sw=1.2)
                else:
                    c, cs = cols[4 + s]
                    L2 = queue[s]
                    on = t - T < L2
                    f.box(90 + t * u, y0 + s * (h + 6), u - 3, h, '', cs if on else '#f1f1f3', c if on else '#e4e4e8', rx=3, sw=1.2)
        f.line(90 + T * u - 1, y0 - 4, 90 + T * u - 1, y0 + 4 * (h + 6), PINK, 2, dash=True)
        f.text(90 + T * u + 4, y0 + 4 * (h + 6) + 18, '整批结束才换下一批', 13, PINK, 'start')
    def draw_cont(y0):
        f.text(40, y0 - 14, '连续批处理（iteration-level）', 18, INK, 'start', 700)
        stream = [(4 + k, [4, 3, 5, 2, 6, 3, 4, 5, 3, 4][k]) for k in range(10)]
        lanes = [[(s, L)] for s, L in enumerate(lens)]
        free = list(lens)
        for req, L in stream:
            s = min(range(4), key=lambda i: free[i])
            if free[s] >= 16:
                break
            lanes[s].append((req, L))
            free[s] += L
        for s, segs in enumerate(lanes):
            t = 0
            for req, L in segs:
                c, cs = cols[req % len(cols)]
                for k in range(L):
                    if t + k < 16:
                        f.box(90 + (t + k) * u, y0 + s * (h + 6), u - 3, h, '', cs, c, rx=3, sw=1.2)
                t += L
    draw_static(60)
    draw_cont(260)
    f.text(90 + 16 * u + 30, 120, '灰色 = 槽位空闲\n长短请求混在一起时\n浪费最严重', 15, MUTED, 'start')
    f.text(90 + 16 * u + 30, 320, '请求一结束，下一次\n迭代就补进新请求\n（需要 PagedAttention\n管理变化的 KV）', 15, MUTED, 'start')
    return f.save('continuous-batching')


def spec_decoding():
    f = Fig(1150, 400, '投机解码', '小的草稿模型连续生成 k 个候选 token，大模型一次前向并行验证全部候选。按 min(1, p/q) 逐个接受，遇到第一个拒绝时从残差分布 norm(max(0, p−q)) 重采样一个 token。一次大模型前向产出多个 token，且输出分布与只用大模型完全一致。')
    toks = ['猫', '坐', '在', '桌', '上']
    f.text(40, 50, '① 草稿模型自回归生成 k=5 个候选（便宜、快）', 18, INK, 'start', 700)
    for i, t in enumerate(toks):
        f.box(60 + i * 90, 75, 76, 50, t, AMBER_S, AMBER, 20)
        if i < 4:
            f.arrow(136 + i * 90, 100, 148 + i * 90, 100, AMBER, 1.5, head=7)
    f.text(40, 175, '② 目标大模型一次前向，并行算出 6 个位置的分布 p', 18, INK, 'start', 700)
    f.box(60, 195, 440, 44, '大模型（1 次前向）', PURPLE_S, PURPLE, 17)
    f.text(40, 290, '③ 逐个验证：以概率 min(1, p/q) 接受', 18, INK, 'start', 700)
    marks = [('✓', GREEN, GREEN_S), ('✓', GREEN, GREEN_S), ('✓', GREEN, GREEN_S), ('✗', PINK, PINK_S), ('', MUTED, '#f1f1f3')]
    for i, (m, c, cs) in enumerate(marks):
        f.box(60 + i * 90, 310, 76, 50, f'{toks[i]} {m}', cs, c, 18)
    f.box(60 + 3 * 90, 365, 76, 30, '重采样 "椅"', '#fff', PINK, 12, PINK)
    rx = 620
    f.text(rx, 90, '这一轮产出 4 个 token（3 个接受 + 1 个重采样），\n只花了 1 次大模型前向。', 16, INK, 'start')
    f.text(rx, 180, '期望每轮产出 (1 − α^(k+1)) / (1 − α)\nα：单个 token 的接受率', 16, PURPLE, 'start', 600, mono=False)
    f.text(rx, 270, '何时失效：', 16, PINK, 'start', 700)
    f.text(rx, 320, '大 batch（已是计算受限，验证不再“免费”）\n接受率低（草稿与目标差异大、高温度）\n草稿模型本身太慢', 15, MUTED, 'start')
    return f.save('spec-decoding')


# ---------------------------------------------------------------------------
# Multimodal & Agent
# ---------------------------------------------------------------------------

def vlm_arch():
    f = Fig(1150, 400, 'VLM 结构：视觉编码器 + 投影层 + LLM', '图像切成 patch 送入 ViT 得到视觉特征，经 2×2 合并与 MLP 投影变成视觉 token，与文本 token 拼接后输入 LLM 生成回答。')
    # image grid
    for i in range(4):
        for j in range(4):
            f.box(40 + j * 34, 120 + i * 34, 32, 32, '', BLUE_S if (i + j) % 2 else '#d3e3f3', BLUE, rx=2, sw=1)
    f.text(108, 290, '图像 → 14×14 patch', 15, MUTED)
    f.arrow(185, 188, 230, 188)
    f.box(235, 140, 150, 96, 'ViT\n（SigLIP / CLIP）', BLUE_S, BLUE, 17)
    f.arrow(385, 188, 425, 188)
    f.box(430, 150, 140, 76, '2×2 合并\n+ MLP 投影', AMBER_S, AMBER, 16)
    f.arrow(570, 188, 610, 188)
    for k in range(4):
        f.box(615 + k * 40, 166, 36, 44, '', AMBER_S, AMBER, rx=4)
    for k in range(4):
        f.box(615 + (4 + k) * 40, 166, 36, 44, '', PURPLE_S, PURPLE, rx=4)
    f.text(695, 150, '视觉 token', 14, AMBER)
    f.text(855, 150, '文本 token', 14, PURPLE)
    f.text(775, 240, '“图里有几只猫？”', 15, PURPLE)
    f.arrow(935, 188, 965, 188)
    f.box(970, 140, 150, 96, 'LLM\n→ “两只”', GREEN_S, GREEN, 17)
    f.text(575, 330, '训练：① 冻结 ViT 与 LLM，只训投影层（图文对齐）② 解冻 LLM（多模态指令数据）③ 偏好对齐 / RL', 15, INK)
    f.text(575, 365, '视觉 token 数 = (H/14)·(W/14)/4：1344×1344 的图约 2304 个 token，常是推理成本的大头', 15, MUTED)
    return f.save('vlm-arch')


def rag_pipeline():
    f = Fig(1150, 430, 'RAG 全链路', '离线阶段把文档解析、切块、向量化并建立索引。在线阶段改写查询，做向量与 BM25 混合检索，重排后把证据拼进提示词，由 LLM 生成带引用的回答。')
    f.text(40, 44, '离线', 18, MUTED, 'start', 700)
    off = [('文档解析\nPDF/表格/OCR', BLUE_S, BLUE), ('切块\n长度+重叠/按结构', BLUE_S, BLUE), ('Embedding\n双塔模型', BLUE_S, BLUE), ('索引\nHNSW + BM25', BLUE_S, BLUE)]
    for i, (t, cs, c) in enumerate(off):
        f.box(40 + i * 210, 60, 180, 70, t, cs, c, 15)
        if i < 3:
            f.arrow(220 + i * 210, 95, 248 + i * 210, 95)
    f.text(40, 194, '在线', 18, MUTED, 'start', 700)
    on = [('用户问题', SOFT, LINE), ('查询改写\n多查询 / HyDE', AMBER_S, AMBER), ('混合检索\n向量 + BM25 → RRF', PURPLE_S, PURPLE),
          ('重排\ncross-encoder', PURPLE_S, PURPLE), ('拼接上下文\n+ 生成', GREEN_S, GREEN)]
    for i, (t, cs, c) in enumerate(on):
        f.box(40 + i * 215, 210, 185, 70, t, cs, c, 15)
        if i < 4:
            f.arrow(225 + i * 215, 245, 253 + i * 215, 245)
    f.arrow(715, 130, 560, 208, MUTED, dash=True)
    f.text(940, 320, '回答 + 引用来源', 16, GREEN, weight=700)
    f.arrow(1000, 280, 1000, 300, GREEN)
    f.text(575, 370, '排错：先看检索结果里有没有答案所需的证据——没有是检索问题（召回、切块、改写），有是生成问题（上下文过长、冲突、不遵循证据）', 15, MUTED)
    f.text(575, 400, '评测：检索看 Recall@k / MRR / NDCG，生成看忠实度、答案正确性与引用准确率', 15, MUTED)
    return f.save('rag-pipeline')


def react_loop():
    f = Fig(1100, 420, 'ReAct Agent 循环', 'Agent 在思考、行动、观察之间循环：模型根据上下文思考并输出工具调用，宿主执行工具并把结果作为观察返回，直到模型给出最终答案或触发步数、预算上限。')
    cx, cy, R = 300, 210, 130
    nodes = [('思考 Thought', 90, PURPLE, PURPLE_S), ('行动 Action\n（工具调用 JSON）', -30, AMBER, AMBER_S), ('观察 Observation\n（工具返回）', 210, GREEN, GREEN_S)]
    pos = []
    for name, deg, c, cs in nodes:
        a = math.radians(deg)
        x, y = cx + R * math.cos(a), cy - R * math.sin(a)
        f.box(x - 95, y - 34, 190, 68, name, cs, c, 15)
        pos.append((x, y))
    for i in range(3):
        x1, y1 = pos[i]; x2, y2 = pos[(i + 1) % 3]
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy)
        f.arrow(x1 + dx / L * 85, y1 + dy / L * 50, x2 - dx / L * 85, y2 - dy / L * 50, INK, 2.5)
    f.box(560, 80, 180, 60, '工具 / 环境', SOFT, LINE, 16)
    f.arrow(pos[1][0] + 95, pos[1][1] - 20, 558, 115, MUTED, dash=True)
    f.arrow(558, 135, pos[1][0] + 70, pos[1][1] + 34, MUTED, dash=True)
    f.box(560, 280, 180, 60, '最终答案', GREEN_S, GREEN, 16)
    f.arrow(pos[0][0] + 95, pos[0][1], 650, 278, GREEN, 2)
    tx = 800
    f.text(tx, 70, '让循环可靠的护栏', 18, INK, 'start', 700)
    f.text(tx, 180, '· 最大步数与 token 预算\n· 检测重复的相同调用\n· 工具超时、重试、幂等\n· 错误信息可操作\n· 高风险操作人工确认\n· 工具返回内容当作数据\n  （防提示注入）', 15, MUTED, 'start')
    f.text(tx, 360, '上下文工程：截断/摘要工具输出、\n外部笔记、子 Agent 隔离上下文', 15, PURPLE, 'start')
    return f.save('react-loop')


ALL = [transformer_block, attention_variants, rope, flash_attention, scaling_law, lr_schedule, moe,
       rlhf_pipeline, ppo_vs_grpo, kl_modes, zero_stages, tensor_parallel, pipeline, ring_allreduce,
       roofline, paged_attention, continuous_batching, spec_decoding, vlm_arch, rag_pipeline, react_loop]

if __name__ == '__main__':
    names = [fn() for fn in ALL]
    print(len(names), 'figures ->', OUT)
