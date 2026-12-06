import math

from lib import *  # noqa: F401,F403


def gpu_arch():
    f = Fig(900, 350, "GPU 的层级结构", "GPU 由多个 SM 组成，每个 SM 有 CUDA Core、Tensor Core、寄存器和共享内存；线程以 32 个为一组的 warp 调度")
    f.heading("GPU 结构：GPU → SM → warp → 线程", "H100 SXM 有 132 个 SM；每个 SM 4 个子分区，各有 Tensor Core 和 32 宽的 warp 调度器")
    f.box(30, 90, 380, 230, "", kind="plain")
    f.text(220, 112, "GPU", size=14, weight=700)
    for i in range(3):
        for j in range(5):
            k = "accent" if (i, j) == (0, 0) else "gray"
            f.box(48 + j * 70, 126 + i * 50, 60, 40, "SM", kind=k, size=12, weight=500)
    f.box(48, 280, 340, 30, "L2 缓存 50 MB  ·  HBM3 80 GB", kind="blue", size=12.5, weight=500)
    f.arrow(108, 146, 470, 120, color=ACCENT, dash="4 3")
    f.box(470, 90, 400, 230, "", kind="accent")
    f.text(670, 112, "一个 SM", size=14, weight=700)
    for q in range(4):
        x = 488 + q * 95
        f.box(x, 126, 85, 104, "", kind="plain")
        f.text(x + 42, 146, "warp 调度", size=11.5, color=MUTED)
        f.box(x + 6, 156, 73, 28, "Tensor Core", kind="green", size=10.5, weight=600)
        f.box(x + 6, 190, 73, 32, "CUDA Core\n×32", kind="gray", size=10.5, weight=500)
    f.box(488, 240, 370, 30, "寄存器文件 256 KB（每线程最多 255 个）", kind="amber", size=12, weight=500)
    f.box(488, 278, 370, 30, "共享内存 / L1：最多 228 KB（SRAM，程序可控）", kind="blue", size=12, weight=500)
    return f


def mem_hierarchy():
    f = Fig(900, 330, "GPU 存储层次", "寄存器、共享内存、L2、HBM、主机内存的容量与带宽，越靠近计算越快越小")
    f.heading("存储层次：越快越小，kernel 优化就是让数据待在上层", "数字为 H100 SXM 的量级；HBM 带宽 3.35 TB/s 已经比算力“慢”约 300 倍（按 FLOP/Byte 计）")
    levels = [("寄存器", "~27 MB（全卡）", "每周期即取", "accent", 180),
              ("共享内存 / L1（SRAM）", "每 SM 228 KB", "~30 TB/s 量级", "green", 300),
              ("L2 缓存", "50 MB", "~10 TB/s 量级", "blue", 420),
              ("HBM 显存", "80 GB", "3.35 TB/s", "amber", 540),
              ("主机内存（经 PCIe / C2C）", "TB 级", "64–900 GB/s", "gray", 660)]
    for i, (n, cap, bw, k, w) in enumerate(levels):
        y = 88 + i * 46
        f.box(450 - w / 2, y, w, 38, n, kind=k, size=13)
        f.text(450 - 340, y + 24, cap, size=12.5, color=MUTED, anchor="start")
        f.text(450 + 340, y + 24, bw, size=12.5, color=MUTED, anchor="end")
    f.text(110, 80, "容量", size=12, color=INK, anchor="start", weight=700)
    f.text(790, 80, "带宽", size=12, color=INK, anchor="end", weight=700)
    return f


def topology():
    f = Fig(900, 340, "rail-optimized 网络拓扑", "每台机器 8 张 GPU 通过 NVSwitch 互联，每张 GPU 对应一张网卡，同号 GPU 连到同一个 leaf 交换机")
    f.heading("机内 NVLink、机间 rail-optimized：同号 GPU 走同一条“轨道”", "8 卡机每卡配 1 张 400G 网卡；第 i 号卡都连到第 i 个 leaf，跨机同号卡之间只需一跳")
    for m in range(3):
        x = 60 + m * 280
        f.box(x, 88, 240, 120, "", kind="plain")
        f.text(x + 120, 106, f"机器 {m}", size=13, weight=700)
        f.box(x + 12, 116, 216, 22, "NVSwitch（机内 900 GB/s）", kind="accent", size=11, weight=500)
        for g in range(8):
            f.box(x + 12 + g * 27, 148, 23, 24, str(g), kind="green" if g in (0, 7) else "gray", size=11, weight=500)
            f.box(x + 12 + g * 27, 180, 23, 18, "", kind="blue")
    for r, (g, c) in enumerate([(0, GREEN), (7, AMBER)]):
        lx = 200 + r * 400
        f.box(lx, 260, 120, 34, f"leaf {g}（rail {g}）", kind="green" if g == 0 else "amber", size=12)
        for m in range(3):
            gx = 60 + m * 280 + 12 + g * 27 + 11
            f.line(gx, 198, lx + 60, 260, color=c, sw=1.3)
    f.text(450, 322, "蓝色小块 = 网卡（IB / RoCE 400 Gb/s ≈ 50 GB/s）；leaf 之上再接 spine 组成胖树", size=12, color=MUTED)
    return f


def mem_breakdown():
    f = Fig(900, 324, "训练显存构成", "7B 模型混合精度 AdamW 训练的显存：参数、梯度、优化器状态和激活")
    f.heading("训练显存 = 模型状态 16Ψ 字节 + 激活 + 杂项", "7B、BF16 混合精度 + AdamW；激活按 seq 4096、micro-batch 1、不重算估计")
    items = [("BF16 参数 2Ψ", 14, BLUE), ("BF16 梯度 2Ψ", 14, "#5d8fd0"), ("FP32 主权重 4Ψ", 28, AMBER),
             ("Adam m 4Ψ", 28, ACCENT), ("Adam v 4Ψ", 28, "#8a7ce0"), ("激活", 66, PINK)]
    x = 50
    total = sum(v for _, v, _ in items)
    for k, (name, v, c) in enumerate(items):
        w = 800 * v / total
        f.rect(x, 110, w, 50, fill=c, stroke="none", rx=4)
        f.text(x + w / 2, 140, f"{v} GB", size=12.5, color=WHITE, weight=700)
        f.text(x + w / 2, 178 + (k % 2) * 15 if k < 2 else 178, name, size=11.5, color=INK)
        x += w
    f.brace(50, 50 + 800 * 112 / total, 206, "模型状态 112 GB：与 batch、序列长度无关", color=ACCENT)
    f.brace(50 + 800 * 112 / total, 850, 206, "激活：∝ batch × seq", color=PINK)
    f.note(50, 262, 800, 40, "ZeRO / FSDP 切模型状态；重算、SP/CP、FlashAttention 降激活；两者要一起看", kind="blue", size=12.5)
    return f


def recompute():
    f = Fig(900, 300, "激活重算", "前向只保存部分检查点激活，反向时从检查点重新计算中间激活")
    f.heading("激活重算：用约 1/3 的额外计算换大部分激活显存", "全量重算只存每层输入；选择性重算只重算注意力的 softmax/dropout 等“占显存多、算得快”的部分")
    for i in range(6):
        x = 60 + i * 135
        ck = i % 3 == 0
        f.box(x, 110, 110, 40, f"层 {i + 1}", kind="accent" if ck else "gray", size=13)
        if i < 5:
            f.arrow(x + 110, 130, x + 135, 130)
        f.text(x + 55, 172, "存输入" if ck else "丢弃", size=12, color=ACCENT if ck else MUTED)
    f.path_arrow([(735, 200), (735, 230), (330, 230), (330, 200)], color=PINK)
    f.text(530, 250, "反向到第 4–6 层时：从层 4 的输入重新前向一遍，再求梯度", size=12.5, color=PINK)
    f.text(450, 284, "显存 O(层数) → O(检查点数 + 段内激活)；计算 ≈ 多一次前向（总量 ×4/3）", size=12.5, color=MUTED)
    return f


def ddp_bucket():
    f = Fig(900, 300, "DDP 梯度分桶与通信重叠", "反向传播从后往前产生梯度，梯度装满一个桶就立即发起 all-reduce，与剩余的反向计算重叠")
    f.heading("DDP：梯度按桶 all-reduce，和反向计算重叠", "反向从最后一层往前算；一个桶（默认 25 MB）凑满就异步发 all-reduce，最后只剩一个桶的通信暴露")
    f.text(40, 118, "计算流", size=13, weight=700, anchor="start")
    for i in range(6):
        f.rect(130 + i * 100, 100, 92, 30, fill=ACCENT, stroke="none", rx=4)
        f.text(176 + i * 100, 120, f"反向 L{6 - i}", size=12, color=WHITE)
    f.text(40, 188, "通信流", size=13, weight=700, anchor="start")
    for b, x in enumerate([330, 530, 730]):
        f.rect(x, 170, 120 if b < 2 else 110, 30, fill=GREEN, stroke="none", rx=4)
        f.text(x + 58, 190, f"all-reduce 桶{b + 1}", size=12, color=WHITE)
    f.brace(730, 840, 214, "暴露的通信", color=PINK)
    f.text(450, 276, "桶太小 → 通信次数多、延迟开销大；桶太大 → 开始通信太晚、重叠不足", size=12.5, color=MUTED)
    return f


def zero_stages():
    f = Fig(900, 380, "ZeRO 三个阶段", "4 张卡上参数、梯度、优化器状态的切分方式与每卡显存")
    f.heading("ZeRO：把冗余的模型状态切开，每卡只存 1/N", "N = 4 卡；Ψ 为参数量；K = 12（FP32 主权重 + Adam m、v）")
    rows = [("DDP", (False, False, False), "(2+2+12)Ψ = 16Ψ"),
            ("ZeRO-1（切优化器）", (False, False, True), "4Ψ + 12Ψ/N"),
            ("ZeRO-2（+ 切梯度）", (False, True, True), "2Ψ + 14Ψ/N"),
            ("ZeRO-3（+ 切参数）", (True, True, True), "16Ψ/N")]
    for i, (c, t) in enumerate([(BLUE, "参数 2Ψ"), (GREEN, "梯度 2Ψ"), (AMBER, "优化器 12Ψ")]):
        f.legend(600 + i * 95, 84, [(c, t)])
    for r, (name, sh, mem) in enumerate(rows):
        y = 110 + r * 64
        f.text(200, y + 28, name, size=13, anchor="end", weight=600)
        for g in range(4):
            x = 215 + g * 130
            for k, (w, c, s) in enumerate([(20, BLUE, sh[0]), (20, GREEN, sh[1]), (72, AMBER, sh[2])]):
                xx = x + [0, 22, 44][k]
                if s:
                    f.rect(xx, y + 8, w, 38, fill=GRAY_SOFT, stroke="none", rx=3)
                    hh = 38 / 4
                    f.rect(xx, y + 8 + g * hh, w, hh, fill=c, stroke="none", rx=2)
                else:
                    f.rect(xx, y + 8, w, 38, fill=c, stroke="none", rx=3)
        f.text(880, y + 32, mem, size=12.5, anchor="end", mono=True)
    f.text(345, 104, "GPU 0 … GPU 3（灰色 = 不存）", size=11.5, color=MUTED)
    f.text(450, 368, "7B 模型 N=64：DDP 112 GB/卡 → ZeRO-3 约 1.75 GB/卡（不含激活）", size=12.5, color=ACCENT, weight=600)
    return f


def fsdp_flow():
    f = Fig(900, 320, "FSDP 一层的前向与反向", "前向前 all-gather 参数，算完释放；反向前再 all-gather，算完梯度 reduce-scatter 回各自分片")
    f.heading("FSDP / ZeRO-3：用时 all-gather，用完就扔", "每卡常驻的只有 1/N 的参数分片；预取（prefetch）让下一层的 all-gather 和本层计算重叠")
    steps = [("all-gather 参数", "green"), ("前向计算", "accent"), ("释放完整参数", "gray"),
             ("all-gather 参数", "green"), ("反向计算", "accent"), ("reduce-scatter\n梯度", "pink")]
    for i, (s, k) in enumerate(steps):
        x = 40 + i * 142
        f.box(x, 120, 128, 50, s, kind=k, size=12.5)
        if i < 5:
            f.arrow(x + 128, 145, x + 142, 145)
    f.brace(40, 452, 182, "前向", color=MUTED)
    f.brace(466, 878, 182, "反向", color=MUTED)
    f.text(450, 250, "通信量：前向 all-gather Ψ + 反向 all-gather Ψ + reduce-scatter Ψ = 3Ψ（DDP 为 2Ψ）", size=12.5)
    f.text(450, 280, "多出的 50% 通信换来参数也只存 1/N", size=12.5, color=ACCENT, weight=600)
    return f


def tp_mlp():
    f = Fig(900, 330, "张量并行的 MLP 切分", "第一个线性层按列切，第二个按行切，中间的激活函数各卡独立计算，最后一次 all-reduce")
    f.heading("Megatron TP：MLP 先列切再行切，只在末尾 all-reduce 一次", "X 每卡都有完整副本；A 按列切 → 各卡得到部分中间激活；B 按行切 → 各卡得到部分和 → all-reduce")
    f.box(40, 130, 70, 70, "X", kind="blue", size=16)
    for g in range(2):
        y = 92 + g * 110
        f.arrow(110, 165, 150, y + 35)
        f.box(150, y, 90, 70, f"A 列{g + 1}", kind="accent", sub="d × d_ff/2", size=13)
        f.arrow(240, y + 35, 275, y + 35)
        f.box(275, y + 10, 90, 50, "GeLU", kind="gray", size=13)
        f.arrow(365, y + 35, 400, y + 35)
        f.box(400, y, 90, 70, f"B 行{g + 1}", kind="amber", sub="d_ff/2 × d", size=13)
        f.arrow(490, y + 35, 540, 165)
        f.text(205, y + 88, f"GPU {g}", size=12, color=MUTED)
    f.circle(565, 165, 24, fill=PINK_SOFT, stroke=PINK, label="Σ", size=16)
    f.text(565, 210, "all-reduce", size=12.5, color=PINK, weight=600)
    f.arrow(589, 165, 640, 165)
    f.box(640, 130, 70, 70, "Y", kind="blue", size=16)
    f.box(735, 100, 150, 140, "", kind="plain")
    f.text(810, 124, "为什么这样切", size=13, weight=700)
    f.text(810, 152, "列切后 GeLU 可以", size=12)
    f.text(810, 172, "各卡独立算", size=12)
    f.text(810, 200, "反过来切就要在", size=12, color=MUTED)
    f.text(810, 220, "GeLU 前多通信一次", size=12, color=MUTED)
    f.text(450, 312, "Attention 同理：Q/K/V 按头列切（每卡算若干个头），输出投影按行切，末尾一次 all-reduce", size=12.5, color=ACCENT)
    return f


def megatron_sp():
    f = Fig(900, 300, "Megatron 序列并行", "TP 区域之外的 LayerNorm 和 Dropout 按序列维切分，all-reduce 被拆成 reduce-scatter 和 all-gather")
    f.heading("序列并行（SP）：把 TP 区域外的 Norm/Dropout 也切开", "all-reduce = reduce-scatter + all-gather：通信量不变，但 Norm/Dropout 的激活只存 1/t")
    xs = [("LayerNorm", "blue", "按序列切 s/t"), ("all-gather", "green", "→ 完整序列"), ("Attention / MLP", "accent", "按头/列切（TP）"),
          ("reduce-scatter", "pink", "→ 按序列切"), ("Dropout + 残差", "blue", "按序列切 s/t")]
    for i, (n, k, sub) in enumerate(xs):
        x = 30 + i * 172
        f.box(x, 120, 150, 60, n, kind=k, sub=sub, size=13)
        if i < 4:
            f.arrow(x + 150, 150, x + 172, 150)
    f.brace(30, 180, 194, "SP 区域", color=BLUE)
    f.brace(374, 524, 194, "TP 区域", color=ACCENT)
    f.brace(718, 868, 194, "SP 区域", color=BLUE)
    f.text(450, 262, "没有 SP 时 TP 区域外的激活在每张卡上都是完整的一份，是 TP 下激活显存的大头", size=12.5, color=MUTED)
    return f


def ring_attention():
    f = Fig(900, 330, "Ring Attention 与 zigzag 切分", "序列切到 4 张卡，K/V 块沿环传递与计算重叠；因果 mask 下用 zigzag 切分平衡负载")
    f.heading("上下文并行：Q 不动，K/V 绕环一圈", "每一步每卡用自己的 Q 和收到的 K/V 块做注意力（online softmax 累加），同时把 K/V 发给下一张卡")
    cx, cy, R = 200, 200, 80
    for g in range(4):
        a = -math.pi / 2 + g * math.pi / 2
        x, y = cx + R * math.cos(a), cy + R * math.sin(a)
        f.circle(x, y, 30, fill=ACCENT_SOFT, stroke=ACCENT, label=f"GPU{g}", size=12)
        a2 = a + math.pi / 2
        x2, y2 = cx + R * math.cos(a2), cy + R * math.sin(a2)
        f.path_arrow([(x + 24 * math.cos(a + 0.9), y + 24 * math.sin(a + 0.9)), (cx + 1.55 * R * math.cos(a + math.pi / 4), cy + 1.55 * R * math.sin(a + math.pi / 4)),
                      (x2 + 24 * math.cos(a2 - 0.9), y2 + 24 * math.sin(a2 - 0.9))], color=GREEN, curved=True)
    f.text(cx, cy + 5, "K/V 环形传递", size=12, color=GREEN)
    f.text(640, 100, "因果 mask 下的切分（序列分 8 块）", size=13, weight=700)
    for r, (name, owner) in enumerate([("顺序切分", [0, 0, 1, 1, 2, 2, 3, 3]), ("zigzag 切分", [0, 1, 2, 3, 3, 2, 1, 0])]):
        y = 130 + r * 80
        f.text(430, y + 20, name, size=12.5, anchor="start")
        cols = [ACCENT, BLUE, GREEN, AMBER]
        for i, o in enumerate(owner):
            f.rect(520 + i * 40, y, 36, 30, fill=cols[o], stroke="none", rx=3)
            f.text(538 + i * 40, y + 20, str(o), size=12, color=WHITE, weight=700)
        f.text(680, y + 52, "GPU3 的计算量是 GPU0 的 7 倍" if r == 0 else "每卡拿首尾各一块，计算量相同", size=12, color=PINK if r == 0 else GREEN)
    return f


def pp_schedule():
    f = Fig(900, 380, "流水线并行调度", "GPipe 先做完所有前向再做反向；1F1B 在稳态交替前向和反向，激活显存更少，气泡相同")
    f.heading("PP 调度：GPipe vs 1F1B（p = 4 个 stage，m = 6 个 micro-batch）", "格子里的数字是 micro-batch 编号；紫 = 前向（1 个单位），绿 = 反向（2 个单位），灰 = 气泡")
    u = 12.5
    p, m = 4, 6

    def simulate(orders):
        end = {}
        tcur = [0] * p
        done = [0] * p
        out = [[] for _ in range(p)]
        while any(done[s] < len(orders[s]) for s in range(p)):
            progressed = False
            for st in range(p):
                if done[st] >= len(orders[st]):
                    continue
                kind, mb = orders[st][done[st]]
                dep = ("F", st - 1, mb) if kind == "F" and st > 0 else (("B", st + 1, mb) if kind == "B" and st < p - 1 else
                                                                        (("F", st, mb) if kind == "B" else None))
                if dep is not None and dep not in end:
                    continue
                t0 = max(tcur[st], end[dep] if dep else 0)
                dur = 1 if kind == "F" else 2
                out[st].append((kind, mb, t0, dur))
                end[(kind, st, mb)] = t0 + dur
                tcur[st] = t0 + dur
                done[st] += 1
                progressed = True
            if not progressed:
                break
        return out, max(tcur)

    def draw(y0, sched, total, title):
        f.text(40, y0 - 8, title, size=13, weight=700, anchor="start")
        for st, row in enumerate(sched):
            yy = y0 + st * 26
            f.text(78, yy + 15, f"S{st}", size=11.5, color=MUTED, anchor="end")
            f.rect(85, yy, total * u - 1, 22, fill=GRAY_SOFT, stroke="none", rx=2)
            for kind, mb, t0, dur in row:
                c = ACCENT if kind == "F" else GREEN
                f.rect(85 + t0 * u, yy, dur * u - 1, 22, fill=c, stroke="none", rx=2)
                f.text(85 + t0 * u + dur * u / 2, yy + 15, str(mb), size=10.5, color=WHITE, weight=600)

    g = [[("F", i) for i in range(1, m + 1)] + [("B", i) for i in range(1, m + 1)] for _ in range(p)]
    o = []
    for st in range(p):
        warm = min(p - 1 - st, m)
        seq = [("F", i) for i in range(1, warm + 1)]
        fi, bi = warm + 1, 1
        while bi <= m:
            if fi <= m:
                seq.append(("F", fi)); fi += 1
            seq.append(("B", bi)); bi += 1
        o.append(seq)
    gs, gt = simulate(g)
    os_, ot = simulate(o)
    draw(100, gs, gt, f"GPipe：先全部前向，再全部反向（每个 stage 要存 m = {m} 份激活）")
    draw(238, os_, ot, f"1F1B：稳态一前一后（最多存 p = {p} 份激活），总时长相同")
    f.text(450, 362, "气泡率 = (p − 1) / (m + p − 1)；交错 1F1B 每卡放 v 个虚拟 stage，气泡再降为 1/v", size=12.5, color=ACCENT, weight=600)
    return f


def parallel_groups():
    f = Fig(900, 340, "多维并行的进程组", "64 张卡按 TP=8、PP=2、DP=4 划分：TP 组在机内，PP 组跨机，DP 组在最外层")
    f.heading("4D 并行怎么排：通信最重的维度放在带宽最高的地方", "64 卡 = TP 8 × PP 2 × DP 4；rank = dp·16 + pp·8 + tp，TP 组恰好是一台机器的 8 张卡")
    for dp in range(4):
        x0 = 40 + dp * 212
        f.box(x0, 90, 196, 190, "", kind="plain")
        f.text(x0 + 98, 110, f"DP 副本 {dp}", size=13, weight=700)
        for pp in range(2):
            y = 122 + pp * 74
            f.box(x0 + 10, y, 176, 62, "", kind="blue" if pp == 0 else "amber")
            f.text(x0 + 98, y + 16, f"PP stage {pp}（机器 {dp * 2 + pp}）", size=11, color=INK)
            for tp in range(8):
                f.rect(x0 + 18 + tp * 20.5, y + 26, 17, 26, fill=ACCENT if tp == 0 else WHITE, stroke=ACCENT, rx=3, sw=1)
    f.text(450, 302, "TP 组（每层 all-reduce，最频繁）→ 机内 NVLink；PP 组（点对点传激活）→ 跨机", size=12.5)
    f.text(450, 324, "DP 组（每步一次梯度 all-reduce，可与反向重叠）→ 最外层；紫色格 = 同一个 DP 组里位置相同的卡", size=12.5, color=MUTED)
    return f


def fp_formats():
    f = Fig(900, 340, "浮点格式位宽", "FP32、TF32、BF16、FP16、FP8 E4M3、E5M2 的符号、指数、尾数位数")
    f.heading("浮点格式：指数位决定范围，尾数位决定精度", "BF16 与 FP32 同范围、精度低；FP16 精度高些但范围小（最大 65504）→ 需要 loss scaling")
    fmts = [("FP32", 1, 8, 23, "±3.4e38"), ("TF32", 1, 8, 10, "同 FP32（仅 Tensor Core 内部）"), ("BF16", 1, 8, 7, "±3.4e38"),
            ("FP16", 1, 5, 10, "±65504"), ("FP8 E4M3", 1, 4, 3, "±448"), ("FP8 E5M2", 1, 5, 2, "±57344")]
    cw = 15
    for i, (n, s, e, m, rng) in enumerate(fmts):
        y = 88 + i * 40
        f.text(120, y + 20, n, size=13, weight=700, anchor="end")
        x = 135
        for cnt, c in [(s, PINK), (e, AMBER), (m, BLUE)]:
            for _ in range(cnt):
                f.rect(x, y + 4, cw - 2, 24, fill=c, stroke="none", rx=2)
                x += cw
        f.text(x + 10, y + 21, rng, size=12, color=MUTED, anchor="start")
    f.legend(700, 100, [(PINK, "符号"), (AMBER, "指数"), (BLUE, "尾数")])
    return f


def fp8_scaling():
    f = Fig(900, 330, "FP8 的缩放粒度", "per-tensor 缩放一个离群值会让其余值下溢；细粒度 block 缩放每块有自己的 scale")
    f.heading("FP8 训练：缩放粒度越细，离群值伤害越小", "DeepSeek-V3：激活按 1×128 tile、权重按 128×128 block 缩放，GEMM 在 Tensor Core 上累加若干步后提升到 FP32")
    for p, (title, blocks) in enumerate([("per-tensor：一个 scale", 1), ("block 缩放：每块一个 scale", 4)]):
        x0 = 60 + p * 430
        f.text(x0 + 170, 102, title, size=13.5, weight=700)
        for i in range(8):
            for j in range(8):
                hot = (i, j) == (1, 6)
                c = PINK if hot else BLUE_SOFT
                if p == 0 and not hot:
                    c = "#eef2f8"
                f.rect(x0 + 30 + j * 34, 118 + i * 22, 30, 18, fill=c, stroke="none", rx=2)
        if blocks == 4:
            for bi in range(2):
                for bj in range(2):
                    f.rect(x0 + 28 + bj * 136, 116 + bi * 88, 136, 88, fill="none", stroke=ACCENT, rx=4, sw=1.6, dash="4 3")
        else:
            f.rect(x0 + 28, 116, 272, 176, fill="none", stroke=ACCENT, rx=4, sw=1.6, dash="4 3")
        f.text(x0 + 170, 314, "离群值（红）拉大 scale，其他值挤成 0" if p == 0 else "只有右上块受影响，其余块精度正常", size=12.5,
               color=PINK if p == 0 else GREEN)
    return f


def collectives():
    f = Fig(900, 400, "集合通信原语", "broadcast、reduce、all-reduce、reduce-scatter、all-gather、all-to-all 在 4 个 rank 上的数据变化")
    f.heading("集合通信原语（4 个 rank）", "每行左边是通信前、右边是通信后；字母表示数据块，Σ 表示求和")
    rows = [("broadcast", ["A", "", "", ""], ["A", "A", "A", "A"]),
            ("all-reduce", ["a", "b", "c", "d"], ["Σ", "Σ", "Σ", "Σ"]),
            ("reduce-scatter", ["a0-3", "b0-3", "c0-3", "d0-3"], ["Σ0", "Σ1", "Σ2", "Σ3"]),
            ("all-gather", ["a", "b", "c", "d"], ["abcd", "abcd", "abcd", "abcd"]),
            ("all-to-all", ["a0-3", "b0-3", "c0-3", "d0-3"], ["abcd0", "abcd1", "abcd2", "abcd3"])]
    for r, (name, before, after) in enumerate(rows):
        y = 90 + r * 58
        f.text(150, y + 26, name, size=13, weight=700, anchor="end", mono=True)
        for g in range(4):
            f.box(165 + g * 70, y + 6, 62, 32, before[g], kind="gray" if before[g] else "plain", size=12, weight=500, mono=True)
            f.box(545 + g * 80, y + 6, 72, 32, after[g], kind="accent", size=12, weight=500, mono=True)
        f.arrow(455, y + 22, 535, y + 22)
    f.text(450, 384, "reduce-scatter：rank i 拿到第 i 块的和；all-to-all：rank i 收到所有 rank 的第 i 块（MoE dispatch）", size=12.5, color=MUTED)
    return f


def ring_allreduce():
    f = Fig(900, 330, "Ring all-reduce", "数据切成 N 块，先 N-1 步 reduce-scatter，再 N-1 步 all-gather，每卡发送 2(N-1)/N 倍数据")
    f.heading("Ring all-reduce：每卡的发送量与卡数无关", "N 卡、数据 S 字节：reduce-scatter N−1 步 + all-gather N−1 步，每步发 S/N → 每卡共发 2(N−1)S/N ≈ 2S")
    cx, cy, R = 190, 200, 90
    for g in range(4):
        a = -math.pi / 2 + g * math.pi / 2
        x, y = cx + R * math.cos(a), cy + R * math.sin(a)
        f.circle(x, y, 32, fill=ACCENT_SOFT, stroke=ACCENT, label=f"r{g}", size=13)
        a2 = a + math.pi / 2
        x2, y2 = cx + R * math.cos(a2), cy + R * math.sin(a2)
        f.arrow(x + 0.4 * (x2 - x) - 6, y + 0.4 * (y2 - y), x + 0.6 * (x2 - x), y + 0.6 * (y2 - y), color=GREEN, sw=2)
    f.text(420, 100, "α–β 代价模型", size=14, weight=700, anchor="start")
    f.text(420, 132, "T = 2(N−1)·α + 2(N−1)/N · S/β", size=13, mono=True, anchor="start")
    f.text(420, 164, "α：每步延迟（几 μs）   β：链路带宽", size=12.5, color=MUTED, anchor="start")
    f.text(420, 200, "大消息：带宽项主导 → ring 接近最优", size=12.5, anchor="start")
    f.text(420, 226, "小消息、大 N：延迟项 2(N−1)α 主导", size=12.5, anchor="start")
    f.text(420, 252, "→ tree / 分层算法把延迟降到 O(log N)", size=12.5, color=ACCENT, anchor="start", weight=600)
    f.text(420, 288, "分层：机内 reduce-scatter → 机间 all-reduce → 机内 all-gather", size=12.5, color=MUTED, anchor="start")
    return f


def gemm_tiling():
    f = Fig(900, 330, "GEMM 分块", "C 的每个块由一个线程块计算，沿 K 维把 A、B 的块加载到共享内存，累加到寄存器")
    f.heading("GEMM 分块：每个线程块算 C 的一块，沿 K 维滑动", "A 的行块和 B 的列块分批载入共享内存（SRAM），在寄存器里累加；数据复用度 ∝ 块大小")
    f.rect(60, 140, 160, 120, fill=BLUE_SOFT, stroke=BLUE, rx=4)
    f.text(140, 280, "A（M × K）", size=12.5)
    for k in range(4):
        f.rect(60 + k * 40, 170, 38, 30, fill=BLUE if k == 1 else "#c8d8ef", stroke="none", rx=2)
    f.rect(280, 90, 120, 160, fill=AMBER_SOFT, stroke=AMBER, rx=4)
    f.text(340, 270, "B（K × N）", size=12.5)
    for k in range(4):
        f.rect(330, 90 + k * 40, 30, 38, fill=AMBER if k == 1 else "#f2dcb4", stroke="none", rx=2)
    f.rect(460, 140, 120, 120, fill=GREEN_SOFT, stroke=GREEN, rx=4)
    f.rect(510, 170, 30, 30, fill=GREEN, stroke="none", rx=2)
    f.text(520, 280, "C（M × N）", size=12.5)
    f.text(250, 190, "×", size=20, weight=700)
    f.text(430, 205, "=", size=20, weight=700)
    f.box(620, 95, 255, 175, "", kind="plain")
    f.text(748, 120, "一次迭代", size=13.5, weight=700)
    f.text(748, 148, "1. A 块、B 块 → 共享内存", size=12.5)
    f.text(748, 172, "2. 线程从 SRAM 读到寄存器", size=12.5)
    f.text(748, 196, "3. Tensor Core 做块乘加", size=12.5)
    f.text(748, 220, "4. K 维下一块（双缓冲预取）", size=12.5)
    f.text(748, 250, "最后把 C 块写回 HBM 一次", size=12.5, color=ACCENT, weight=600)
    f.text(320, 312, "深色 = 当前这一步正在使用的块", size=12, color=MUTED)
    return f


def fused_ce():
    f = Fig(900, 300, "分块交叉熵", "大词表的 logits 不整体物化，按 token 块计算 logits、log-sum-exp 和梯度")
    f.heading("融合 / 分块交叉熵：不物化 [tokens × vocab] 的 logits", "例：8K token × 152K 词表 × FP32 = 5 GB 的 logits（再加同样大的梯度）；分块后只占一个块的大小")
    f.box(40, 110, 140, 60, "hidden", kind="blue", sub="[T, d]", size=14)
    f.arrow(180, 140, 225, 140)
    for i in range(4):
        x = 225 + i * 120
        f.box(x, 100, 105, 80, f"块 {i + 1}", kind="accent" if i == 0 else "gray", sub="h_i · Wᵀ → loss_i", size=13)
    f.arrow(705, 140, 745, 140)
    f.box(745, 110, 125, 60, "Σ loss", kind="green", size=14)
    f.text(450, 222, "每块：算 logits → log-sum-exp → 该块损失，并直接算出 ∂h、累加 ∂W，然后丢掉 logits", size=12.5)
    f.text(450, 252, "Liger Kernel、Cut Cross-Entropy 等实现；大词表模型训练的峰值显存往往就在这里", size=12.5, color=MUTED)
    return f


def profile_timeline():
    f = Fig(900, 330, "训练 profile 时间线", "计算流与通信流的时间线，展示通信暴露、小 kernel 间隙和数据加载等待")
    f.heading("读 profile：找 GPU 空闲的时段，再找是谁让它闲着", "Nsight Systems / PyTorch Profiler 时间线示意：计算流上的空白就是要优化的地方")
    f.text(40, 118, "CPU", size=12.5, weight=700, anchor="start")
    f.rect(110, 104, 150, 22, fill=AMBER, stroke="none", rx=3)
    f.text(185, 120, "dataloader", size=11.5, color=WHITE)
    for i in range(14):
        f.rect(270 + i * 40, 104, 30, 22, fill="#e8c38a", stroke="none", rx=2)
    f.text(40, 168, "计算流", size=12.5, weight=700, anchor="start")
    segs = [(260, 140, ACCENT), (410, 30, ACCENT), (446, 12, ACCENT), (464, 12, ACCENT), (482, 12, ACCENT), (500, 150, ACCENT), (720, 120, ACCENT)]
    for x, w, c in segs:
        f.rect(x, 154, w, 26, fill=c, stroke="none", rx=3)
    f.text(40, 218, "通信流", size=12.5, weight=700, anchor="start")
    f.rect(420, 204, 200, 26, fill=GREEN, stroke="none", rx=3)
    f.rect(650, 204, 70, 26, fill=PINK, stroke="none", rx=3)
    f.text(685, 222, "暴露", size=11.5, color=WHITE)
    f.brace(110, 258, 192, "等数据", color=AMBER)
    f.brace(446, 494, 192, "小 kernel", color=MUTED)
    f.brace(650, 718, 242, "计算在等通信", color=PINK)
    f.text(450, 300, "对策：数据预取/多 worker；融合算子与 CUDA Graph；分桶重叠、调整并行配置让通信藏在计算后面", size=12.5, color=ACCENT)
    return f


def ckpt_interval():
    f = Fig(900, 320, "checkpoint 间隔的权衡", "间隔太短保存开销大，间隔太长故障时丢失的计算多，总浪费在中间有最小值")
    f.heading("checkpoint 间隔：保存开销 vs 故障回滚损失", "Young 公式：最优间隔 ≈ √(2 · 保存耗时 · MTBF)；异步保存把保存耗时压到秒级 → 可以存得更勤")
    X, Y, W, H = 90, 90, 520, 190
    f.axes(X, Y, W, H, xlabel="checkpoint 间隔", ylabel="浪费的时间占比")
    f.curve(lambda t: 0.5 / t, 0.4, 10, X, Y, W, H, (0, 10), (0, 1.3), color=BLUE, label="保存开销 ∝ C/τ", lat=1.0)
    f.curve(lambda t: 0.06 * t, 0.4, 10, X, Y, W, H, (0, 10), (0, 1.3), color=PINK, label="回滚损失 ∝ τ/2M", lat=8.6)
    f.curve(lambda t: 0.5 / t + 0.06 * t, 0.4, 10, X, Y, W, H, (0, 10), (0, 1.3), color=ACCENT, label="总计", lat=5.0)
    opt = math.sqrt(0.5 / 0.06)
    ox = X + W * opt / 10
    f.line(ox, Y, ox, Y + H, dash="4 4")
    f.text(ox, Y + H + 18, "τ*", size=12, color=ACCENT, weight=700)
    f.box(650, 100, 225, 170, "", kind="plain")
    f.text(762, 128, "算一下", size=14, weight=700)
    f.text(762, 158, "万卡集群 MTBF ≈ 3 小时", size=12.5)
    f.text(762, 184, "同步保存 C = 5 分钟", size=12.5)
    f.text(762, 210, "→ τ* ≈ √(2·5·180) ≈ 42 分钟", size=12.5, color=ACCENT)
    f.text(762, 240, "异步 C = 10 秒 → τ* ≈ 8 分钟", size=12.5, color=GREEN)
    return f


def async_ckpt():
    f = Fig(900, 280, "异步 checkpoint", "训练只暂停把状态拷到 CPU 内存的时间，写入存储在后台进行")
    f.heading("异步 checkpoint：训练只为“GPU → CPU 拷贝”停顿", "同步保存要等写完分布式存储；异步保存先快照到 pinned 内存，后台线程慢慢写，下一次保存前确保写完")
    f.text(40, 118, "同步", size=13, weight=700, anchor="start")
    for i, (w, c, s) in enumerate([(150, ACCENT, "训练"), (260, PINK, "写存储（训练停）"), (150, ACCENT, "训练")]):
        x = 110 + sum(v for v, _, _ in [(150, 0, 0), (260, 0, 0), (150, 0, 0)][:i])
        f.rect(x, 100, w - 4, 30, fill=c, stroke="none", rx=4)
        f.text(x + w / 2, 120, s, size=12, color=WHITE)
    f.text(40, 198, "异步", size=13, weight=700, anchor="start")
    f.rect(110, 180, 146, 30, fill=ACCENT, stroke="none", rx=4)
    f.text(183, 200, "训练", size=12, color=WHITE)
    f.rect(260, 180, 40, 30, fill=AMBER, stroke="none", rx=4)
    f.text(280, 240, "拷到 CPU", size=11.5, color=AMBER)
    f.rect(304, 180, 400, 30, fill=ACCENT, stroke="none", rx=4)
    f.text(504, 200, "训练继续", size=12, color=WHITE)
    f.rect(304, 214, 260, 14, fill=PINK_SOFT, stroke=PINK, rx=3)
    f.text(590, 226, "后台写存储", size=11.5, color=PINK, anchor="start")
    return f


def straggler():
    f = Fig(900, 300, "慢节点", "同步训练中每一步都要等最慢的那张卡，一个慢节点拖慢整个集群")
    f.heading("同步训练里，最慢的那张卡决定每一步的时间", "每步结束要做集合通信，快卡都在等；万卡规模下，出现一张降频或网络退化的卡的概率很高")
    for g in range(8):
        y = 92 + g * 20
        w = 300 if g != 5 else 450
        f.rect(140, y, w, 15, fill=ACCENT if g != 5 else PINK, stroke="none", rx=3)
        if g != 5:
            f.rect(140 + w, y, 150, 15, fill=GRAY_SOFT, stroke="none", rx=3)
        f.text(130, y + 12, f"rank {g}", size=11.5, color=MUTED, anchor="end")
    f.line(592, 86, 592, 256, color=INK, dash="4 3")
    f.text(600, 100, "all-reduce", size=12, anchor="start")
    f.box(660, 120, 215, 130, "", kind="plain")
    f.text(767, 144, "怎么找", size=13.5, weight=700)
    f.text(767, 170, "每 rank 计时各阶段耗时", size=12)
    f.text(767, 192, "看谁的“等待”最短", size=12)
    f.text(767, 214, "GPU 频率/温度/ECC 计数", size=12)
    f.text(767, 236, "NCCL 单链路带宽测试", size=12)
    return f


def framework_stack():
    f = Fig(900, 320, "训练框架生态", "PyTorch 原生、DeepSpeed、Megatron-Core 及上层框架的关系")
    f.heading("训练框架的分层", "底层是 PyTorch 与通信库；中间是并行与显存优化引擎；上层是面向预训练、微调、RL 的框架")
    f.box(40, 250, 820, 40, "PyTorch（autograd、DTensor、torch.compile） + NCCL / CUDA", kind="ink", size=13)
    mids = [("FSDP2 / TorchTitan", "PyTorch 原生，按参数分片", "blue"), ("DeepSpeed", "ZeRO 1/2/3、Offload、PP", "amber"),
            ("Megatron-Core", "TP/PP/CP/EP、FP8、分布式优化器", "accent"), ("其他", "veScale · ColossalAI · MindSpeed", "gray")]
    for i, (n, s, k) in enumerate(mids):
        f.box(40 + i * 207, 160, 197, 70, n, kind=k, sub=s, size=13.5)
    tops = [("预训练", "Megatron-LM · NeMo · TorchTitan · nanotron"), ("微调", "HF Accelerate · LLaMA-Factory · swift"),
            ("RL", "verl · OpenRLHF · NeMo-RL · slime")]
    for i, (n, s) in enumerate(tops):
        f.box(40 + i * 276, 80, 264, 60, n, kind="green", sub=s, size=13.5)
    return f


def design_example():
    f = Fig(900, 340, "70B 模型并行方案示例", "512 张 H800 训练 70B 稠密模型的并行切分与每卡显存估算")
    f.heading("示例：70B 稠密模型、512 卡、序列 8K", "TP 8（机内）× PP 4 × DP 16，ZeRO-1 切优化器；每卡显存估算如下")
    f.box(40, 90, 320, 220, "", kind="plain")
    f.text(200, 114, "切分", size=14, weight=700)
    for i, s in enumerate(["TP = 8：一台机器 8 卡，每层 1/8", "PP = 4：80 层 → 每 stage 20 层",
                           "DP = 16：512 / (8 × 4)", "SP 开启，激活按 TP 切", "全局 batch 1024 × 8K = 8M token",
                           "micro-batch 1，梯度累积 64"]):
        f.text(60, 146 + i * 26, s, size=12.5, anchor="start")
    rows = [("参数 BF16", "70B×2/32 = 4.4 GB", BLUE), ("梯度 BF16", "4.4 GB", "#5d8fd0"),
            ("优化器 12Ψ / (32·16)", "70B×12/512 = 1.6 GB", AMBER), ("激活（选择性重算）", "≈ 20–30 GB", PINK), ("合计", "≈ 35–45 GB < 80 GB", GREEN)]
    for i, (n, v, c) in enumerate(rows):
        y = 100 + i * 42
        f.rect(390, y, 14, 30, fill=c, stroke="none", rx=3)
        f.text(415, y + 20, n, size=12.5, anchor="start", weight=600)
        f.text(870, y + 20, v, size=12.5, anchor="end", mono=True)
    f.text(630, 322, "再用 6ND 估时间：6 × 70e9 × 2T / (512 × 989T × 0.4) ≈ 48 天", size=12.5, color=ACCENT, weight=600)
    return f


def rl_resource():
    f = Fig(900, 340, "RL 训练的资源分配", "共置模式分时切换生成与训练；分离模式两组 GPU 并行工作，比例需要让生成速度与训练速度匹配")
    f.heading("RL 资源分配：让生成速度 ≈ 训练消耗速度", "256 卡训练 32B 推理模型：先测单实例生成速度 G 与训练吞吐 T，再分配卡数；比例不对，一边就会空等")
    f.text(40, 116, "共置", size=13.5, weight=700, anchor="start")
    f.rect(120, 98, 430, 30, fill=ACCENT, stroke="none", rx=4)
    f.text(335, 118, "256 卡生成（长尾拖到最后）", size=12, color=WHITE)
    f.rect(554, 98, 200, 30, fill=GREEN, stroke="none", rx=4)
    f.text(654, 118, "256 卡训练", size=12, color=WHITE)
    f.text(770, 118, "切换开销", size=12, color=MUTED, anchor="start")
    f.text(40, 196, "分离", size=13.5, weight=700, anchor="start")
    for i in range(3):
        f.rect(120 + i * 250, 170, 240, 26, fill=ACCENT, stroke="none", rx=4)
        f.text(240 + i * 250, 188, f"128 卡生成 批 {i + 1}", size=12, color=WHITE)
        f.rect(250 + i * 250, 202, 235 if i < 2 else 125, 26, fill=GREEN, stroke="none", rx=4)
        f.text(250 + i * 250 + (117 if i < 2 else 62), 220, f"128 卡训练 批 {i + 1}", size=12, color=WHITE)
    f.note(40, 252, 820, 60, "", kind="amber")
    f.text(450, 276, "估算：每迭代 67M token；生成 G × 实例数 vs 训练 6N × token / (卡数 × 峰值 × MFU)", size=12.5)
    f.text(450, 298, "例中 192+64 时训练是瓶颈（约 680 s vs 280 s）→ 调成 128+128 再实测", size=12.5, color=ACCENT, weight=600)
    return f


FIGS = {
    "gpu-arch": gpu_arch,
    "mem-hierarchy": mem_hierarchy,
    "topology": topology,
    "mem-breakdown": mem_breakdown,
    "recompute": recompute,
    "ddp-bucket": ddp_bucket,
    "zero-stages": zero_stages,
    "fsdp-flow": fsdp_flow,
    "tp-mlp": tp_mlp,
    "megatron-sp": megatron_sp,
    "ring-attention": ring_attention,
    "pp-schedule": pp_schedule,
    "parallel-groups": parallel_groups,
    "fp-formats": fp_formats,
    "fp8-scaling": fp8_scaling,
    "collectives": collectives,
    "ring-allreduce": ring_allreduce,
    "gemm-tiling": gemm_tiling,
    "fused-ce": fused_ce,
    "profile-timeline": profile_timeline,
    "ckpt-interval": ckpt_interval,
    "async-ckpt": async_ckpt,
    "straggler": straggler,
    "framework-stack": framework_stack,
    "design-example": design_example,
    "rl-resource": rl_resource,
}
