import math

from lib import *  # noqa: F401,F403


def gen_loop():
    f = Fig(900, 300, "自回归生成流程", "tokenize、prefill、逐步 decode、采样、detokenize 流式输出")
    f.heading("一次请求的生命周期：prefill 一次，decode 很多次", "prefill 并行处理整个 prompt 并写入 KV cache；decode 每步只算 1 个新 token")
    f.box(30, 120, 110, 56, "tokenize", kind="gray", sub="文本 → id", size=14)
    f.arrow(140, 148, 175, 148)
    f.box(175, 110, 170, 76, "prefill", kind="blue", sub="n 个 token 一次前向", size=15)
    f.arrow(345, 148, 385, 148)
    f.text(365, 205, "产出首 token", size=12, color=BLUE)
    f.box(385, 110, 200, 76, "decode × m 步", kind="accent", sub="每步 1 token，读全部权重+KV", size=15)
    f.path_arrow([(560, 186), (560, 222), (410, 222), (410, 190)], color=ACCENT)
    f.text(485, 240, "采样出的 token 拼回输入", size=12, color=ACCENT)
    f.arrow(585, 148, 625, 148)
    f.box(625, 120, 120, 56, "采样", kind="amber", sub="温度/top-p", size=14)
    f.arrow(745, 148, 775, 148)
    f.box(775, 120, 100, 56, "detokenize", kind="green", sub="流式 SSE", size=13)
    f.note(175, 258, 410, 30, "KV cache：prefill 写入 n 个位置，decode 每步追加 1 个", kind="blue", size=12.5)
    return f


def roofline():
    f = Fig(900, 340, "Roofline 与推理阶段", "横轴算术强度，纵轴可达算力；decode 小 batch 位于访存受限区，prefill 位于计算受限区")
    f.heading("Roofline：decode 被带宽卡住，prefill 被算力卡住", "H100：989 TFLOPS / 3.35 TB/s ≈ 295 FLOP/Byte 是拐点；BF16 权重下 batch=b 的 decode 强度约为 b")
    X, Y, W, H = 90, 90, 500, 200
    f.axes(X, Y, W, H, xlabel="算术强度 FLOP/Byte（对数）", ylabel="可达 TFLOPS")
    knee = X + W * 0.55
    f.poly([(X, Y + H), (knee, Y + 12), (X + W, Y + 12)], color=INK, sw=2.4)
    f.text(knee + 120, Y + 4, "算力上限 989", size=12, color=INK)
    f.text(X + 120, Y + 120, "带宽斜坡 3.35 TB/s", size=12, color=MUTED, anchor="start")
    f.line(knee, Y + 12, knee, Y + H, dash="4 4")
    f.text(knee, Y + H + 18, "≈295", size=11.5, color=MUTED)
    pts = [(X + 40, "decode b=1", PINK), (X + 160, "decode b=32", AMBER), (X + W * 0.82, "prefill 2K", GREEN)]
    for px, name, c in pts:
        py = Y + H - (px - X) / (knee - X) * (H - 12) if px < knee else Y + 12
        f.circle(px, py, 7, fill=c, stroke=c)
        f.text(px + 10, py - 10, name, size=12.5, color=c, anchor="start", weight=600)
    f.box(630, 95, 245, 195, "", kind="plain")
    f.text(752, 122, "怎么读", size=14, weight=700)
    f.text(752, 152, "左边：加算力没用，要省字节", size=12.5)
    f.text(752, 176, "→ 量化权重/KV、加大 batch", size=12.5, color=MUTED)
    f.text(752, 210, "右边：字节不是瓶颈，要省 FLOP", size=12.5)
    f.text(752, 234, "→ FlashAttention、稀疏、FP8", size=12.5, color=MUTED)
    f.text(752, 270, "decode 加 batch = 沿斜坡往右走", size=12.5, color=ACCENT, weight=600)
    return f


def metrics_timeline():
    f = Fig(900, 260, "推理延迟指标", "请求到达、排队、首 token、逐 token 间隔与结束对应 TTFT、TPOT 和 E2E 延迟")
    f.heading("TTFT、TPOT、E2E：一条时间线看懂", "E2E = TTFT + (输出 token 数 − 1) × TPOT；流式场景用户最敏感的是 TTFT")
    y = 140
    f.line(40, y, 860, y, color=INK, sw=1.6)
    f.rect(60, y - 18, 90, 36, fill=GRAY_SOFT, stroke="none", rx=6)
    f.text(105, y + 5, "排队", size=12.5)
    f.rect(150, y - 18, 140, 36, fill=BLUE_SOFT, stroke=BLUE, rx=6)
    f.text(220, y + 5, "prefill", size=12.5)
    for i in range(9):
        x = 300 + i * 62
        f.rect(x, y - 14, 46, 28, fill=ACCENT_SOFT, stroke=ACCENT, rx=5)
        f.text(x + 23, y + 5, f"t{i + 1}", size=12)
    f.brace(60, 300, y - 26, "TTFT", color=BLUE, up=True)
    f.brace(300, 362, y + 26, "TPOT / ITL", color=ACCENT)
    f.brace(60, 846, y + 62, "E2E 延迟", color=INK)
    f.text(60, 186, "↑ 请求到达", size=12, color=MUTED, anchor="start")
    return f


def batch_tradeoff():
    f = Fig(900, 320, "batch size 对吞吐与延迟的影响", "batch 增大时吞吐先线性上升后饱和，单 token 延迟先几乎不变后上升")
    f.heading("加 batch：吞吐近乎白送，直到撞上算力或显存", "访存受限区里多一个请求几乎不增加每步时间；过了拐点每步时间开始线性增长")
    X, Y, W, H = 90, 90, 520, 190
    f.axes(X, Y, W, H, xlabel="batch size", ylabel="相对值")
    f.curve(lambda b: min(b, 64) / 64 * 0.9 + (0.06 * math.log(b / 64 + 1) if b > 64 else 0), 1, 256, X, Y, W, H,
            (0, 256), (0, 1.1), color=GREEN, label="吞吐 token/s", lat=200)
    f.curve(lambda b: 0.25 + (0.0035 * (b - 64) if b > 64 else 0.0002 * b), 1, 256, X, Y, W, H,
            (0, 256), (0, 1.1), color=PINK, label="TPOT", lat=220)
    kx = X + W * 64 / 256
    f.line(kx, Y, kx, Y + H, dash="4 4")
    f.text(kx, Y - 4, "拐点", size=12, color=MUTED)
    f.box(650, 100, 225, 170, "", kind="plain")
    f.text(762, 128, "SLO 决定选哪个点", size=14, weight=700)
    f.text(762, 160, "离线批处理：拉满 batch", size=12.5)
    f.text(762, 186, "在线对话：TPOT ≤ 50ms", size=12.5)
    f.text(762, 212, "下取最大 batch", size=12.5)
    f.text(762, 246, "目标 = goodput", size=12.5, color=ACCENT, weight=600)
    return f


def kv_size():
    f = Fig(900, 320, "不同模型每个 token 的 KV cache 大小", "MHA、GQA、MLA 每 token KV 字节数对比，BF16")
    f.heading("每个 token 占多少 KV（BF16）：2 · L · n_kv · d_head · 2 字节", "GQA 把 KV 头从 32 降到 8；MLA 只缓存 512 维的压缩向量 + 64 维 RoPE 键")
    rows = [("Llama-2-7B（MHA，32 层×32 头）", 512, PINK), ("Llama-3-8B（GQA，32 层×8 头）", 128, AMBER),
            ("Llama-3-70B（GQA，80 层×8 头）", 320, BLUE), ("DeepSeek-V3（MLA，61 层×576 维）", 68.6, GREEN)]
    for i, (name, kb, c) in enumerate(rows):
        y = 100 + i * 48
        f.text(330, y + 20, name, size=13, anchor="end")
        f.rect(345, y + 4, 420 * kb / 512, 26, fill=c, stroke="none", rx=4)
        f.text(345 + 420 * kb / 512 + 8, y + 22, f"{kb:g} KB", size=12.5, anchor="start", weight=600)
    f.text(450, 302, "32K 上下文 × batch 32 时，Llama-2-7B 需要 512 GB KV，Llama-3-8B 需要 128 GB", size=12.5, color=ACCENT, weight=600)
    return f


def paged():
    f = Fig(900, 360, "PagedAttention 块表", "两个请求的逻辑块通过块表映射到不连续的物理块，共享前缀块引用计数为 2")
    f.heading("PagedAttention：KV 像虚拟内存一样按块分配", "每块 16 个 token；逻辑上连续、物理上分散；相同前缀可以共享物理块（引用计数 + 写时复制）")
    f.text(40, 105, "请求 A 逻辑块", size=13, weight=700, anchor="start")
    f.text(40, 245, "请求 B 逻辑块", size=13, weight=700, anchor="start")
    a = ["系统提示", "A 的问题", "A 生成中"]
    b = ["系统提示", "B 的问题"]
    for i, s in enumerate(a):
        f.box(40 + i * 92, 115, 84, 40, s, kind="green" if i == 0 else "blue", size=12)
    for i, s in enumerate(b):
        f.box(40 + i * 92, 255, 84, 40, s, kind="green" if i == 0 else "amber", size=12)
    f.box(340, 130, 150, 150, "", kind="plain")
    f.text(415, 156, "块表", size=14, weight=700)
    f.text(415, 186, "A: 7 → 2 → 9", size=12.5, mono=True)
    f.text(415, 214, "B: 7 → 4", size=12.5, mono=True)
    f.text(415, 250, "块 7 ref=2", size=12.5, color=GREEN, weight=600)
    f.arrow(316, 135, 340, 170)
    f.arrow(224, 275, 340, 230)
    f.text(690, 105, "GPU 物理块池", size=13, weight=700)
    kinds = {7: "green", 2: "blue", 9: "blue", 4: "amber"}
    for k in range(12):
        x = 530 + (k % 4) * 88
        y = 120 + (k // 4) * 62
        f.box(x, y, 78, 50, f"#{k}", kind=kinds.get(k, "plain"), size=13)
    f.arrow(490, 205, 525, 205)
    f.text(690, 320, "空闲块随用随取；碎片只出现在每个请求的最后一块", size=12.5, color=MUTED)
    return f


def kv_evict():
    f = Fig(900, 330, "KV 淘汰策略", "滑动窗口、StreamingLLM 的 attention sink 加窗口、H2O 的重要 token 加窗口、SnapKV 按问题选择")
    f.heading("KV 淘汰：留下哪些 token 的 K/V", "绿色 = 保留；同样只保留 8 个位置，不同策略留的不一样")
    rows = [("滑动窗口", lambda i: i >= 16),
            ("StreamingLLM：sink + 窗口", lambda i: i < 2 or i >= 18),
            ("H2O：累计注意力高的 + 窗口", lambda i: i in (0, 5, 9, 13) or i >= 20),
            ("SnapKV：按问题末尾窗口打分", lambda i: i in (3, 4, 10, 11, 12) or i >= 21)]
    for r, (name, keep) in enumerate(rows):
        y = 100 + r * 52
        f.text(250, y + 22, name, size=13, anchor="end")
        for i in range(24):
            f.rect(265 + i * 25, y + 6, 21, 24, fill=GREEN if keep(i) else GRAY_SOFT, stroke="none", rx=3)
    f.text(265, 316, "← 最早的 token", size=12, color=MUTED, anchor="start")
    f.text(860, 316, "最新的 token →", size=12, color=MUTED, anchor="end")
    return f


def kivi():
    f = Fig(900, 330, "KIVI 的量化方向", "Key 存在离群通道，按通道量化；Value 没有明显离群通道，按 token 量化")
    f.heading("KIVI：K 按通道（per-channel）量化，V 按 token 量化", "K 的离群值集中在少数通道 → 沿 token 方向分组，同一通道共享 scale；V 的误差影响按注意力加权平均 → 按 token 分组")
    for p, (name, outlier_cols, by_col) in enumerate([("Key 缓存", (2, 5), True), ("Value 缓存", (), False)]):
        x0 = 80 + p * 420
        f.text(x0 + 150, 110, name, size=14, weight=700)
        for i in range(6):
            for j in range(8):
                hot = j in outlier_cols
                c = PINK if hot else (BLUE_SOFT if (i + j) % 2 else "#d9e5f6")
                f.rect(x0 + j * 36, 125 + i * 28, 32, 24, fill=c, stroke="none", rx=3)
        if by_col:
            for j in range(8):
                f.rect(x0 + j * 36 - 2, 122, 36, 172, fill="none", stroke=ACCENT, rx=4, sw=1.3, dash="3 3")
            f.text(x0 + 150, 312, "每一列（通道）一个 scale", size=12.5, color=ACCENT, weight=600)
        else:
            for i in range(6):
                f.rect(x0 - 3, 123 + i * 28, 290, 28, fill="none", stroke=ACCENT, rx=4, sw=1.3, dash="3 3")
            f.text(x0 + 150, 312, "每一行（token）一个 scale", size=12.5, color=ACCENT, weight=600)
        f.text(x0 - 12, 128, "token", size=11.5, color=MUTED, anchor="end")
    return f


def continuous_batching():
    f = Fig(900, 360, "静态批处理与 continuous batching", "静态批处理等整批结束；continuous batching 每个迭代都可以加入新请求、移除已完成请求")
    f.heading("continuous batching：以“一步 decode”为单位调度", "静态：短请求结束后槽位空着，新请求要等整批完成；continuous：空出来的槽位下一步就被新请求填上")
    lens_static = [5, 9, 3, 7]
    cols = [ACCENT, BLUE, GREEN, AMBER]
    f.text(40, 108, "静态", size=14, weight=700, anchor="start")
    for r, L in enumerate(lens_static):
        for t in range(9):
            fill = cols[r] if t < L else GRAY_SOFT
            f.rect(120 + t * 34, 95 + r * 22, 30, 18, fill=fill, stroke="none", rx=3)
    for r in range(4):
        for t in range(9, 14):
            f.rect(120 + t * 34, 95 + r * 22, 30, 18, fill=PINK_SOFT, stroke="none", rx=3)
    f.text(120 + 11.5 * 34, 210, "新请求 E、F 在等", size=12, color=PINK)
    f.text(40, 258, "连续批", size=14, weight=700, anchor="start")
    seq = [[0] * 5 + [4] * 6 + [6] * 3, [1] * 9 + [7] * 5, [2] * 3 + [5] * 8 + [8] * 3, [3] * 7 + [9] * 7]
    pal = [ACCENT, BLUE, GREEN, AMBER, PINK, "#8f6fd8", "#3a9e7a", "#d38a3a", "#6aa0e0", "#c65a8a"]
    for r, row in enumerate(seq):
        for t, k in enumerate(row):
            f.rect(120 + t * 34, 245 + r * 22, 30, 18, fill=pal[k], stroke="none", rx=3)
    f.text(600, 345, "横轴 = decode 迭代；每种颜色一个请求", size=12, color=MUTED)
    return f


def chunked_prefill():
    f = Fig(900, 320, "chunked prefill", "长 prompt 的 prefill 被切成块，每个迭代和正在 decode 的请求一起组成固定 token 预算的批次")
    f.heading("chunked prefill：把长 prefill 切块，和 decode 拼进同一个批次", "每步 token 预算 = 512：decode 请求各占 1 个，剩下的给 prefill 块；decode 不再被整段长 prefill 卡住")
    f.text(40, 112, "不切块", size=13.5, weight=700, anchor="start")
    f.rect(140, 95, 420, 30, fill=BLUE, stroke="none", rx=4)
    f.text(350, 115, "8K prompt 的 prefill（这一步 decode 全部停顿）", size=12.5, color=WHITE)
    for t in range(6):
        f.rect(570 + t * 48, 95, 42, 30, fill=ACCENT, stroke="none", rx=4)
    f.text(40, 192, "切块", size=13.5, weight=700, anchor="start")
    for t in range(6):
        x = 140 + t * 120
        f.rect(x, 170, 112, 34, fill=BLUE_SOFT, stroke=BLUE, rx=4)
        f.text(x + 56, 192, f"prefill 块 {t + 1}", size=12)
        f.rect(x, 208, 112, 18, fill=ACCENT, stroke="none", rx=3)
        f.text(x + 56, 222, "decode ×k", size=11.5, color=WHITE)
    f.text(450, 270, "效果：TPOT 的尾延迟下降、GPU 每步都在算力和带宽之间更均衡", size=13, color=ACCENT, weight=600)
    f.text(450, 296, "代价：长 prompt 的 TTFT 略增（多次读权重 + 重复读已写入的 KV）", size=12.5, color=MUTED)
    return f


def pd_disagg():
    f = Fig(900, 330, "PD 分离架构", "请求先到 prefill 实例计算 KV，再通过高速网络把 KV 传给 decode 实例继续生成")
    f.heading("PD 分离：prefill 和 decode 放到不同的 GPU 池", "prefill 计算密集、decode 访存密集；分开后各自选最优的并行度和 batch，互不干扰")
    f.box(30, 140, 110, 60, "请求", kind="gray", size=14)
    f.arrow(140, 170, 180, 170)
    f.box(180, 130, 120, 80, "调度器", kind="ink", sub="负载 / 前缀感知", size=14)
    f.arrow(300, 170, 350, 170)
    f.box(350, 90, 170, 160, "", kind="blue")
    f.text(435, 115, "Prefill 池", size=14, weight=700)
    for i in range(3):
        f.box(370, 128 + i * 38, 130, 30, f"P{i + 1}  TP=4", kind="plain", size=12, weight=500)
    f.arrow(520, 170, 620, 170, color=ACCENT, label="KV 按层传输", loff=(0, -10))
    f.text(570, 196, "RDMA / NVLink", size=11.5, color=MUTED)
    f.box(620, 90, 170, 160, "", kind="accent")
    f.text(705, 115, "Decode 池", size=14, weight=700)
    for i in range(3):
        f.box(640, 128 + i * 38, 130, 30, f"D{i + 1}  大 batch", kind="plain", size=12, weight=500)
    f.arrow(790, 170, 860, 170)
    f.text(870, 175, "流式", size=12, color=MUTED, anchor="end")
    f.note(180, 272, 610, 34, "TTFT 只受 prefill 池负载影响，TPOT 只受 decode 池负载影响 → 分别按 SLO 扩缩", kind="green", size=12.5)
    return f


def dp_ep():
    f = Fig(900, 340, "DP attention 与 EP MoE", "注意力部分按数据并行复制，MoE 专家分布在所有 GPU 上，通过 all-to-all 分发与汇聚 token")
    f.heading("大 EP 推理：attention 走 DP，专家走 EP", "每张卡一份 attention（含自己请求的 KV），专家切到全部卡；DeepSeek-V3 decode 用 EP=144 左右的规模")
    for g in range(4):
        x = 60 + g * 205
        f.box(x, 95, 180, 50, f"GPU {g}：attention", kind="blue", sub="请求子集 + 自己的 KV", size=13)
        f.box(x, 230, 180, 50, f"专家 {g * 64}–{g * 64 + 63}", kind="amber", size=13)
    f.rect(40, 165, 820, 46, fill=ACCENT_SOFT, stroke=ACCENT, rx=8)
    f.text(450, 186, "dispatch：all-to-all 把每个 token 发到它路由到的专家所在卡", size=12.5, weight=600)
    f.text(450, 203, "combine：再 all-to-all 收回加权求和", size=12, color=MUTED)
    f.text(450, 312, "好处：KV 不重复、专家权重不重复、每个专家拿到足够多 token 做大矩阵乘；难点：通信隐藏与负载均衡", size=12.5, color=ACCENT)
    return f


def quant_map():
    f = Fig(900, 300, "对称与非对称量化", "对称量化零点固定为 0，非对称量化用 zero-point 覆盖偏移的取值范围")
    f.heading("量化 = 线性映射：x ≈ s · (q − z)", "对称：z = 0，s = max|x| / 127；非对称：s = (max − min) / 255，z 让 min 映射到 0")
    for p, (name, lo, hi, qlo, qhi, note) in enumerate([("对称 INT8", -2.0, 2.0, "−127", "127", "范围以 0 为中心，适合权重"),
                                                       ("非对称 UINT8", -0.3, 3.7, "0", "255", "适合 ReLU/GELU 后偏正的激活")]):
        y = 110 + p * 95
        f.text(40, y + 4, name, size=13.5, weight=700, anchor="start")
        f.line(180, y, 640, y, color=INK, sw=1.4)
        f.text(180, y - 10, f"{lo}", size=12, color=MUTED)
        f.text(640, y - 10, f"{hi}", size=12, color=MUTED)
        f.line(180, y + 45, 640, y + 45, color=ACCENT, sw=1.4)
        f.text(180, y + 63, qlo, size=12, color=ACCENT)
        f.text(640, y + 63, qhi, size=12, color=ACCENT)
        for k in range(9):
            xx = 180 + k * 460 / 8
            f.line(xx, y + 3, xx, y + 42, color=LINE, sw=1)
        zx = 180 + (0 - lo) / (hi - lo) * 460
        f.circle(zx, y, 5, fill=PINK, stroke=PINK)
        f.text(zx, y - 12, "0", size=12, color=PINK, weight=700)
        f.text(780, y + 25, note, size=12.5, color=MUTED)
    return f


def smoothquant():
    f = Fig(900, 330, "SmoothQuant 尺度迁移", "激活的离群通道除以 s，权重对应行乘以 s，乘积不变，激活变得容易量化")
    f.heading("SmoothQuant：把激活的离群值“搬”到权重上", "Y = (X·diag(s)⁻¹)·(diag(s)·W)；s_j = max|X_j|^α / max|W_j|^(1−α)，α≈0.5")
    import random
    random.seed(3)
    xs = [random.uniform(0.3, 1.0) for _ in range(16)]
    xs[4], xs[11] = 9.0, 7.0
    ws = [random.uniform(0.6, 1.2) for _ in range(16)]
    def bars(x0, vals, color, title, vmax):
        f.text(x0 + 150, 105, title, size=13, weight=700)
        for i, v in enumerate(vals):
            h = 150 * v / vmax
            f.rect(x0 + i * 19, 270 - h, 15, h, fill=color, stroke="none", rx=2)
    bars(40, xs, PINK, "激活 X 每通道 max（离群 ×10）", 9)
    s = [math.sqrt(x / w) for x, w in zip(xs, ws)]
    bars(480, [x / k for x, k in zip(xs, s)], BLUE, "平滑后 X/s（变平）", 9)
    f.arrow(365, 190, 465, 190, color=ACCENT, label="÷ s_j", loff=(0, -10))
    f.text(450, 312, "代价转移给权重：W 的对应行 × s_j，权重本来很平，多一点起伏仍好量化 → W8A8 可用", size=12.5, color=ACCENT)
    return f


def specdec():
    f = Fig(900, 330, "投机解码流程", "草稿模型连续猜 γ 个 token，目标模型一次前向并行验证，接受最长匹配前缀并补一个 token")
    f.heading("投机解码：小模型猜，大模型一次验", "目标模型一次前向处理 γ+1 个位置，代价约等于 decode 1 步（访存受限）；接受规则保证输出分布不变")
    words = ["今天", "天气", "很", "好", "吗"]
    f.text(40, 118, "草稿模型", size=13.5, weight=700, anchor="start")
    for i, w in enumerate(words):
        f.box(150 + i * 90, 98, 78, 34, w, kind="amber", size=13)
    f.text(620, 118, "γ = 5，逐个生成（便宜）", size=12.5, color=MUTED, anchor="start")
    f.text(40, 200, "目标模型", size=13.5, weight=700, anchor="start")
    f.rect(140, 170, 465, 56, fill=BLUE_SOFT, stroke=BLUE, rx=8)
    f.text(372, 203, "一次前向，得到 6 个位置的分布 p", size=13)
    res = [("✓", "green"), ("✓", "green"), ("✓", "green"), ("✗ → 不", "pink")]
    for i, (s, k) in enumerate(res):
        f.box(150 + i * 90, 250, 78, 34, s, kind=k, size=13)
    f.text(620, 272, "接受 3 个 + 修正 1 个 = 本步产出 4 个", size=12.5, color=ACCENT, weight=600, anchor="start")
    f.text(450, 314, "第 i 个草稿 token 以 min(1, p/q) 概率接受；拒绝时从 norm(max(0, p − q)) 重采样", size=12.5, color=MUTED)
    return f


def spec_speedup():
    f = Fig(900, 320, "投机解码期望加速", "每步期望产出 token 数随接受率 alpha 和草稿长度 gamma 变化")
    f.heading("每步期望产出 (1 − α^(γ+1)) / (1 − α)", "α = 单个草稿 token 的接受率；α 低时加长 γ 几乎没用，还会浪费草稿和验证的算力")
    X, Y, W, H = 90, 90, 520, 190
    f.axes(X, Y, W, H, xlabel="接受率 α", ylabel="每步 token 数",
           xticks=[(X + W * k / 5, f"{k / 5:.1f}") for k in range(6)], yticks=[(Y + H - H * k / 8, str(k)) for k in (1, 3, 5, 7)])
    for g, c, lat in [(2, BLUE, 0.95), (4, ACCENT, 0.93), (8, PINK, 0.86)]:
        f.curve(lambda a, g=g: (1 - a ** (g + 1)) / (1 - a) if a < 0.999 else g + 1, 0, 0.98, X, Y, W, H, (0, 1), (0, 8),
                color=c, label=f"γ={g}", lat=lat)
    f.box(650, 100, 225, 170, "", kind="plain")
    f.text(762, 128, "实际加速还要扣掉", size=14, weight=700)
    f.text(762, 160, "草稿模型的耗时", size=12.5)
    f.text(762, 186, "验证 γ+1 个位置的额外计算", size=12.5)
    f.text(762, 212, "大 batch 时验证不再“免费”", size=12.5)
    f.text(762, 246, "典型：2–3×（EAGLE 类）", size=12.5, color=ACCENT, weight=600)
    return f


def flashdecoding():
    f = Fig(900, 320, "FlashDecoding", "decode 时 query 只有一个，沿 KV 序列维切成多块并行计算，再用 log-sum-exp 合并")
    f.heading("FlashDecoding：decode 时沿 KV 长度切分并行", "batch 小、query 只有 1 个时，按 (batch × head) 并行喂不满 GPU；把长 KV 切成 S 段分给不同 SM")
    f.box(40, 140, 80, 50, "q", kind="accent", sub="1 个 token", size=15)
    for s in range(4):
        x = 170 + s * 150
        f.box(x, 100, 130, 40, f"KV 段 {s + 1}", kind="blue", size=13)
        f.arrow(x + 65, 140, x + 65, 170)
        f.box(x, 170, 130, 50, f"SM 组 {s + 1}", kind="plain", sub="局部 o, m, ℓ", size=13)
        f.arrow(x + 65, 220, 450, 255, color=MUTED, sw=1.2)
    f.arrow(120, 165, 165, 165)
    f.box(370, 255, 160, 44, "合并（log-sum-exp）", kind="green", size=13)
    f.text(560, 282, "o = Σ e^(m_s−M) ℓ_s o_s / Σ e^(m_s−M) ℓ_s", size=12, mono=True, anchor="start", color=MUTED)
    return f


def constrained():
    f = Fig(900, 320, "约束解码", "语法状态机决定当前允许的 token 集合，把不允许的 token 的 logits 设为负无穷")
    f.heading("约束解码：每一步用语法给 logits 打掩码", "JSON schema → 语法/状态机；当前状态下不合法的 token 置为 −∞，采样只能落在合法集合里")
    f.box(40, 100, 300, 60, '{"name": "Ann", "age": ', kind="plain", mono=True, size=13)
    f.text(190, 182, "已生成前缀，状态机处于“等待整数”", size=12, color=MUTED)
    f.arrow(340, 130, 390, 130)
    toks = [("1", True), ("2", True), ("4", True), ('"', False), ("abc", False), ("}", False), ("-", True), ("null", False)]
    for i, (t, ok) in enumerate(toks):
        x = 400 + (i % 4) * 118
        y = 95 + (i // 4) * 50
        f.box(x, y, 106, 38, t, kind="green" if ok else "gray", size=13, mono=True, color=None if ok else MUTED)
    f.text(635, 210, "绿：允许；灰：logits = −∞", size=12, color=MUTED)
    f.note(40, 240, 820, 50, "XGrammar：把词表 token 分成“与上下文无关、可预计算”和“需要运行时检查”两类，掩码生成和 GPU 前向重叠，几乎零开销", kind="blue", size=12.5)
    return f


def radix():
    f = Fig(900, 340, "RadixAttention 前缀树", "多个请求共享相同前缀的 KV，以基数树组织，按 LRU 淘汰叶子节点")
    f.heading("RadixAttention：所有请求的 KV 组织成一棵前缀树", "新请求沿树匹配最长前缀，命中部分直接复用 KV，只 prefill 剩下的部分；淘汰时按 LRU 从叶子删起")
    f.box(360, 90, 180, 42, "系统提示（共享）", kind="green", size=13)
    kids = [(130, "few-shot 示例 A", "blue"), (450, "用户 1 第 1 轮", "accent"), (730, "用户 2 第 1 轮", "accent")]
    for x, s, k in kids:
        f.box(x - 90, 175, 180, 40, s, kind=k, size=12.5)
        f.arrow(450, 132, x, 175)
    for x, s in [(60, "问题 1"), (200, "问题 2")]:
        f.box(x - 55, 255, 110, 36, s, kind="plain", size=12.5)
        f.arrow(130, 215, x, 255)
    f.box(395, 255, 110, 36, "第 2 轮", kind="accent", size=12.5)
    f.arrow(450, 215, 450, 255)
    f.box(675, 255, 110, 36, "第 2 轮", kind="accent", size=12.5)
    f.arrow(730, 215, 730, 255)
    f.text(450, 322, "多轮对话、few-shot、agent 反复调用同一前缀时命中率很高；配合缓存感知调度（先跑命中多的请求）", size=12.5, color=ACCENT)
    return f


def prefill_cost():
    f = Fig(900, 320, "长上下文 prefill 成本", "prefill 时间随上下文长度增长，线性部分来自矩阵乘，二次部分来自注意力")
    f.heading("长 prompt 的 TTFT：线性项 + 二次项", "8B 模型：每 token 线性 FLOPs ≈ 2N = 16 GFLOP；注意力每 token 约 2·L·d·n，n ≈ 60K 时两者持平")
    X, Y, W, H = 90, 90, 520, 190
    f.axes(X, Y, W, H, xlabel="上下文长度（K token）", ylabel="prefill FLOPs（相对）",
           xticks=[(X + W * k / 4, str(k * 32)) for k in range(5)])
    lin = lambda n: 16e9 * n * 1e3
    att = lambda n: 2 * 32 * 4096 * (n * 1e3) ** 2
    f.curve(lambda n: (lin(n) + att(n)) / 1e16, 0, 128, X, Y, W, H, (0, 128), (0, 1.2), color=PINK, label="总计", lat=110)
    f.curve(lambda n: lin(n) / 1e16, 0, 128, X, Y, W, H, (0, 128), (0, 1.2), color=BLUE, label="线性层", lat=120, dash="5 4")
    f.box(650, 100, 225, 170, "", kind="plain")
    f.text(762, 128, "长上下文的对策", size=14, weight=700)
    f.text(762, 160, "前缀缓存：不重复 prefill", size=12.5)
    f.text(762, 186, "稀疏 prefill（MInference）", size=12.5)
    f.text(762, 212, "序列/上下文并行切长度", size=12.5)
    f.text(762, 238, "PD 分离隔离长 prefill", size=12.5)
    return f


def serving():
    f = Fig(900, 360, "LLM 服务系统架构", "网关限流、路由、多副本推理实例、自动扩缩、监控")
    f.heading("一个线上 LLM 服务的骨架", "网关做鉴权与限流；路由按负载和前缀亲和分发；推理实例按 SLO 扩缩；指标回流到扩缩与告警")
    f.box(30, 150, 100, 56, "客户端", kind="gray", size=14)
    f.arrow(130, 178, 165, 178)
    f.box(165, 140, 130, 76, "网关", kind="ink", sub="鉴权 · 限流 · 计费", size=14)
    f.arrow(295, 178, 330, 178)
    f.box(330, 140, 150, 76, "路由", kind="accent", sub="最少负载 · 前缀亲和", size=14)
    for i, (s, k) in enumerate([("模型 A 副本 ×N", "blue"), ("模型 A 副本（PD 分离）", "blue"), ("小模型（降级）", "amber")]):
        y = 92 + i * 66
        f.box(540, y, 200, 50, s, kind=k, size=13)
        f.arrow(480, 178, 540, y + 25, sw=1.3)
    f.box(770, 120, 110, 120, "", kind="plain")
    f.text(825, 145, "监控", size=13.5, weight=700)
    for j, s in enumerate(["TTFT P99", "TPOT P99", "KV 利用率", "抢占率", "错误率"]):
        f.text(825, 168 + j * 16, s, size=11.5, color=MUTED)
    f.box(540, 300, 200, 40, "自动扩缩（按排队与 SLO）", kind="green", size=12.5)
    f.path_arrow([(825, 240), (825, 320), (740, 320)], color=GREEN)
    f.text(250, 300, "冷启动：权重从对象存储加载要几分钟", size=12, color=MUTED)
    f.text(250, 320, "→ 预热池、镜像内置权重、P2P 分发", size=12, color=MUTED)
    return f


def lookahead():
    f = Fig(900, 300, "Lookahead decoding", "用 Jacobi 迭代并行猜测多个未来 token，收集 n-gram 池，再验证")
    f.heading("Lookahead decoding：不需要草稿模型的并行解码", "Jacobi 迭代同时更新窗口里的多个位置，收敛轨迹里产生的 n-gram 放进池子，下一步拿来验证")
    for it in range(4):
        y = 100 + it * 40
        f.text(130, y + 20, f"迭代 {it}", size=12.5, color=MUTED, anchor="end")
        for j in range(6):
            fixed = j < it + 1
            f.box(150 + j * 74, y, 66, 30, f"y{j + 1}", kind="green" if fixed else "gray", size=12, weight=500)
    f.text(600, 135, "每次迭代：把窗口里所有位置", size=12.5, anchor="start")
    f.text(600, 158, "用上一轮的猜测同时重算一遍", size=12.5, anchor="start")
    f.text(600, 194, "最少每轮确定 1 个 token", size=12.5, color=GREEN, anchor="start", weight=600)
    f.text(600, 218, "命中的 n-gram 一次多收几个", size=12.5, color=GREEN, anchor="start", weight=600)
    f.text(450, 282, "适合有大量重复片段的输出（代码、结构化文本）；加速一般 1.5–2×", size=12.5, color=ACCENT)
    return f


def tp_pp():
    f = Fig(900, 350, "推理中的 TP 与 PP", "TP 每层所有卡同时计算一部分并 all-reduce，单请求延迟下降；PP 按层切分，单请求依次经过每段，延迟不降")
    f.heading("TP 让一个请求变快，PP 只让更多请求同时跑", "4 卡、一个 decode 步：TP 每卡读 1/4 权重并行算；PP 每卡读 1/4 权重但要排队经过 4 段")
    f.text(40, 112, "TP=4", size=14, weight=700, anchor="start")
    for g in range(4):
        y = 95 + g * 24
        f.rect(120, y, 150, 18, fill=ACCENT, stroke="none", rx=3)
        f.rect(270, y, 26, 18, fill=PINK, stroke="none", rx=3)
    f.text(300, 145, "← all-reduce", size=12, color=PINK, anchor="start")
    f.brace(120, 296, 196, "一步 ≈ 1/4 读权重时间 + 通信", color=ACCENT)
    f.text(40, 252, "PP=4", size=14, weight=700, anchor="start")
    for g in range(4):
        y = 236 + g * 16
        f.rect(120 + g * 150, y, 140, 13, fill=BLUE, stroke="none", rx=3)
    f.brace(120, 710, 306, "一步 = 4 段串行，单请求延迟不降；靠多个 micro-batch 填满流水线提吞吐", color=BLUE)
    f.box(650, 92, 225, 110, "", kind="plain")
    f.text(762, 118, "什么时候用", size=13.5, weight=700)
    f.text(762, 146, "TP：机内 NVLink，降延迟", size=12.5)
    f.text(762, 172, "PP：跨机、显存不够", size=12.5)
    return f


def vllm_v1():
    f = Fig(900, 320, "vLLM V1 进程架构", "API 服务进程负责 HTTP、tokenize、detokenize，通过 ZeroMQ 与引擎核心进程通信，引擎核心包含调度器和执行器，驱动 GPU worker")
    f.heading("vLLM V1：把 CPU 杂活和 GPU 主循环拆进不同进程", "API 进程处理 HTTP 与 (de)tokenize；EngineCore 只做“调度 → 执行”的忙循环，GPU 不再等 Python")
    f.box(30, 110, 180, 150, "", kind="gray")
    f.text(120, 134, "API 服务进程", size=13.5, weight=700)
    for j, t in enumerate(["OpenAI 兼容 HTTP", "tokenize / 多模态预处理", "detokenize / 流式输出"]):
        f.text(120, 166 + j * 28, t, size=12)
    f.arrow(210, 170, 290, 170, color=ACCENT, both=True, label="ZeroMQ", loff=(0, -10))
    f.box(290, 100, 300, 170, "", kind="accent")
    f.text(440, 124, "EngineCore 进程（忙循环）", size=13.5, weight=700)
    f.box(310, 140, 125, 110, "调度器", kind="plain", sub="统一 token 预算", size=13)
    f.box(450, 140, 125, 110, "执行器", kind="plain", sub="持久化 batch", size=13)
    f.arrow(435, 195, 450, 195)
    f.arrow(590, 185, 640, 185)
    for g in range(4):
        f.box(640 + (g % 2) * 120, 110 + (g // 2) * 80, 108, 62, f"GPU worker {g}", kind="blue", sub="分段 CUDA Graph", size=12)
    f.text(450, 302, "统一调度：每个请求只有“已算 token 数 / 待算 token 数”，prefill、chunked prefill、前缀命中、投机解码统一处理", size=12, color=MUTED)
    return f


def capacity():
    f = Fig(900, 330, "推理容量规划步骤", "从显存、带宽、算力依次推出单实例并发和 QPS，再得出实例数")
    f.heading("容量规划：显存 → 带宽 → 算力 → QPS → 实例数", "例：Llama-3-70B FP8、H100、输入 2000 / 输出 500 token、P99 TPOT < 50 ms、峰值 50 QPS")
    steps = [("显存", "TP=4：权重 70 GB\nKV 可用 ≈ 210 GB", "blue"),
             ("带宽", "每步读 ≈ 21 GB/卡\n≈ 12–25 ms / 步", "accent"),
             ("算力", "prefill 0.14 s/请求\n挤占 decode 时间", "amber"),
             ("单实例", "batch 128 → 约 5 QPS", "green"),
             ("实例数", "50 / 5 × 1.3 ≈ 13 个\n= 52 张卡", "pink")]
    for i, (t, sub, k) in enumerate(steps):
        x = 30 + i * 172
        f.box(x, 100, 150, 46, t, kind=k, size=15)
        f.box(x, 156, 150, 74, sub, kind="plain", size=12, weight=500)
        if i < 4:
            f.arrow(x + 150, 123, x + 172, 123)
    f.note(30, 256, 840, 46, "最后用真实长度分布 + 泊松到达压测，校验 P99 TTFT / TPOT；不达标再上 PD 分离、前缀缓存或投机解码", kind="blue", size=12.5)
    return f


FIGS = {
    "gen-loop": gen_loop,
    "roofline": roofline,
    "metrics-timeline": metrics_timeline,
    "batch-tradeoff": batch_tradeoff,
    "kv-size": kv_size,
    "paged": paged,
    "kv-evict": kv_evict,
    "kivi": kivi,
    "continuous-batching": continuous_batching,
    "chunked-prefill": chunked_prefill,
    "pd-disagg": pd_disagg,
    "dp-ep": dp_ep,
    "tp-pp": tp_pp,
    "quant-map": quant_map,
    "smoothquant": smoothquant,
    "specdec": specdec,
    "spec-speedup": spec_speedup,
    "flashdecoding": flashdecoding,
    "constrained": constrained,
    "radix": radix,
    "prefill-cost": prefill_cost,
    "serving": serving,
    "lookahead": lookahead,
    "vllm-v1": vllm_v1,
    "capacity": capacity,
}
