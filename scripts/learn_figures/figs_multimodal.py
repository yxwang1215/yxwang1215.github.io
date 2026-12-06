import math

from lib import *  # noqa: F401,F403


def vlm_arch():
    f = Fig(900, 360, "视觉语言模型的三段式结构与四种连接方式", "视觉编码器、连接器、语言模型；连接器可以是 MLP、重采样器、交叉注意力或早融合")
    f.heading("VLM = 视觉编码器 + 连接器 + LLM", "连接方式决定视觉 token 数、训练成本和对文本能力的影响")
    f.box(40, 100, 120, 70, "图像", kind="gray", sub="H × W × 3", size=15)
    f.arrow(160, 135, 200, 135)
    f.box(200, 100, 150, 70, "ViT 编码器", kind="blue", sub="CLIP / SigLIP", size=15)
    f.arrow(350, 135, 390, 135)
    f.box(390, 100, 150, 70, "连接器", kind="accent", sub="对齐到 LLM 的维度", size=15)
    f.arrow(540, 135, 580, 135)
    f.box(580, 100, 280, 70, "LLM", kind="green", sub="视觉 token 与文本 token 一起处理", size=16)
    rows = [
        ("MLP 投影", "LLaVA / Qwen-VL / InternVL", "token 数不变（可先 2×2 合并）", "accent"),
        ("重采样器", "Q-Former / Perceiver", "固定 32–64 个 query，细节易丢", "amber"),
        ("交叉注意力", "Flamingo / Llama 3.2-V", "不占序列长度，LLM 可冻结", "blue"),
        ("早融合", "Chameleon / Emu3", "图像离散成 token，一个模型", "pink"),
    ]
    for i, (a, b, c, k) in enumerate(rows):
        x = 40 + i * 210
        f.box(x, 214, 195, 46, a, kind=k, size=15)
        f.text(x + 97, 284, b, size=12.5, color=INK)
        f.text(x + 97, 306, c, size=12, color=MUTED)
    f.path_arrow([(465, 170), (465, 196), (137, 196), (137, 214)], color=ACCENT, dash="4 4")
    f.line(465, 196, 765, 196, color=ACCENT, dash="4 4")
    for x in (347, 557, 765):
        f.arrow(x, 196, x, 214, color=ACCENT, dash="4 4")
    return f


def clip_siglip():
    f = Fig(900, 370, "CLIP 与 SigLIP 的损失对比", "CLIP 对相似度矩阵按行和按列做 softmax；SigLIP 对每个格子独立做二分类")
    f.heading("CLIP：每行每列做 softmax；SigLIP：每格做 sigmoid", "对角线是配对的图文（正例），其余都是负例")
    n, cell = 5, 34
    for side, (x0, title, sub) in enumerate([(70, "CLIP（InfoNCE）", "行 softmax + 列 softmax，需要全局归一化"),
                                             (500, "SigLIP（sigmoid）", "每格独立的二分类，无需全局归一化")]):
        f.text(x0 + 170, 102, title, size=15, weight=700)
        f.text(x0 + 170, 352, sub, size=12.5, color=MUTED)
        gx, gy = x0 + 85, 118
        f.grid(gx, gy, n, n, cell, lambda i, j: GREEN_SOFT if i == j else (PINK_SOFT if side else GRAY_SOFT), gap=3,
               labels=lambda i, j: "+" if i == j else ("−" if side else ""))
        for k in range(n):
            f.text(gx - 14, gy + k * (cell + 3) + cell / 2 + 4, f"I{k + 1}", size=11.5, color=MUTED)
            f.text(gx + k * (cell + 3) + cell / 2, gy - 6, f"T{k + 1}", size=11.5, color=MUTED)
        if side == 0:
            f.rect(gx - 3, gy + 2 * (cell + 3) - 3, n * (cell + 3) + 3, cell + 6, fill="none", stroke=ACCENT, sw=2, rx=6)
            f.rect(gx + 3 * (cell + 3) - 3, gy - 3, cell + 6, n * (cell + 3) + 3, fill="none", stroke=BLUE, sw=2, rx=6, dash="5 3")
            f.text(gx + n * (cell + 3) + 12, gy + 2 * (cell + 3) + cell / 2 + 4, "图→文", size=12, color=ACCENT, anchor="start")
            f.text(gx + 3 * (cell + 3) + cell / 2, gy + n * (cell + 3) + 16, "文→图", size=12, color=BLUE)
        else:
            f.rect(gx + 1 * (cell + 3) - 3, gy + 3 * (cell + 3) - 3, cell + 6, cell + 6, fill="none", stroke=PINK, sw=2, rx=6)
            f.text(gx + n * (cell + 3) + 12, gy + 3 * (cell + 3) + cell / 2 + 4, "σ(t·s + b)", size=12, color=PINK, anchor="start", mono=True)
    f.line(450, 92, 450, 330, color=LINE)
    return f


def token_count():
    f = Fig(900, 330, "视觉 token 数计算示例", "1344×1344 图像在 Qwen2-VL 中：14 像素一个 patch，2×2 合并，得到 2304 个 token")
    f.heading("token 数 = (H/patch)·(W/patch) ÷ 合并倍数", "以 Qwen2-VL 为例：patch 14，2×2 合并后每个 token 对应 28×28 像素")
    f.box(40, 110, 150, 150, "", kind="gray")
    f.text(115, 180, "1344 × 1344", size=14, weight=700)
    f.text(115, 202, "原图", size=12.5, color=MUTED)
    f.arrow(190, 185, 245, 185, label="14×14 切块")
    f.grid(258, 120, 8, 8, 14, lambda i, j: BLUE_SOFT, gap=2)
    f.text(322, 268, "96 × 96 = 9216 个 patch", size=13, weight=600)
    f.arrow(395, 185, 470, 185, label="2×2 合并")
    f.grid(482, 128, 4, 4, 28, lambda i, j: ACCENT_SOFT, gap=4)
    f.text(544, 268, "48 × 48 = 2304 个 token", size=13, weight=600)
    f.arrow(610, 185, 660, 185)
    f.box(660, 120, 210, 130, "", kind="green")
    f.text(765, 152, "对比", size=14, weight=700)
    f.text(765, 180, "LLaVA-1.5：336² → 576", size=12.5)
    f.text(765, 204, "InternVL：每 448² 切片 → 256", size=12.5)
    f.text(765, 228, "像素 ×4，token 约 ×4", size=12.5, color=MUTED)
    f.note(40, 286, 830, 30, "token 数与像素数成正比：分辨率翻倍，token 数和 prefill 计算约翻 4 倍（注意力部分更多）", size=13)
    return f


def mrope():
    f = Fig(900, 320, "M-RoPE 的三维位置 ID", "文本 token 三个分量相同，等价于一维 RoPE；图像 token 的时间分量相同，高和宽分量按网格变化")
    f.heading("M-RoPE：把位置拆成（时间, 高, 宽）三个分量", "文本三分量相同；图像按二维网格编号；下一段文本从最大位置 + 1 继续")
    items = [("文", (0, 0, 0)), ("本", (1, 1, 1))]
    x = 40
    for s, (t, h, w) in items:
        f.box(x, 110, 70, 40, s, kind="plain", size=14)
        f.text(x + 35, 172, f"({t},{h},{w})", size=12, color=MUTED, mono=True)
        x += 80
    gx, gy = 220, 96
    for i in range(2):
        for j in range(3):
            f.box(gx + j * 92, gy + i * 76, 84, 40, f"img", kind="blue", size=13)
            f.text(gx + j * 92 + 42, gy + i * 76 + 58, f"(2,{2 + i},{2 + j})", size=12, color=MUTED, mono=True)
    f.box(530, 110, 70, 40, "问", kind="plain", size=14)
    f.text(565, 172, "(5,5,5)", size=12, color=MUTED, mono=True)
    f.box(610, 110, 70, 40, "题", kind="plain", size=14)
    f.text(645, 172, "(6,6,6)", size=12, color=MUTED, mono=True)
    f.brace(220, 490, 250, "2×3 的图像网格：时间分量都是 2，高、宽从起点 2 开始编号", color=BLUE)
    f.note(700, 100, 170, 84, "", kind="green")
    f.text(785, 128, "视频：时间分量", size=12.5)
    f.text(785, 150, "按帧递增（Qwen2.5-VL", size=12.5)
    f.text(785, 172, "起对齐到绝对时间）", size=12.5)
    f.text(450, 300, "下一段文本的位置 = 前面所有位置 ID 的最大值 + 1（这里是 4 + 1 = 5）", size=12.5, color=MUTED)
    return f


def train_stages():
    f = Fig(900, 330, "VLM 的三阶段训练流程", "阶段一只训连接器；阶段二解冻 LLM（常连同 ViT）做指令微调；阶段三做偏好对齐或 RL")
    f.heading("三阶段：对齐 → 指令微调 → 偏好对齐 / RL", "越往后数据越少、越精，解冻的参数越多")
    stages = [
        ("阶段一：对齐", "图文对 / caption", "数十万到数亿对", ["ViT 冻结", "连接器 训练", "LLM 冻结"]),
        ("阶段二：指令微调", "VQA / OCR / 图表 / grounding / 视频", "数百万条", ["ViT 训练（小学习率）", "连接器 训练", "LLM 训练"]),
        ("阶段三：对齐 / RL", "偏好对 / 可验证题", "数万到数十万", ["ViT 多冻结", "连接器 训练", "LLM 训练"]),
    ]
    for i, (t, d, n, parts) in enumerate(stages):
        x = 40 + i * 285
        f.box(x, 96, 260, 52, t, kind=["accent", "blue", "green"][i], sub=d, size=15)
        for k, p in enumerate(parts):
            frozen = "冻结" in p or "多冻结" in p
            f.box(x + 20, 166 + k * 40, 220, 32, p, kind="gray" if frozen else "amber", size=13, weight=500)
        f.text(x + 130, 300, n, size=12.5, color=MUTED)
        if i < 2:
            f.arrow(x + 260, 122, x + 285, 122)
    return f


def video_pipe():
    f = Fig(900, 320, "视频理解的处理流程", "采样帧、逐帧编码、时空压缩，长视频再加记忆或检索")
    f.heading("视频：采样 → 编码 → 时空压缩 →（长视频）记忆 / 检索", "token 预算是硬约束：64 帧 × 256 token ≈ 1.6 万 token")
    xs = [40, 215, 390, 565]
    labels = [("帧采样", "均匀 / 关键帧 / 自适应"), ("逐帧编码", "ViT，相邻 2 帧可合并"),
              ("时空压缩", "池化 / 合并 / 剪枝"), ("LLM", "带时间戳的 token 序列")]
    for i, (x, (a, b)) in enumerate(zip(xs, labels)):
        f.box(x, 104, 155, 62, a, kind=["gray", "blue", "accent", "green"][i], sub=b, size=15)
        if i < 3:
            f.arrow(x + 155, 135, x + 175, 135)
    f.box(740, 104, 130, 62, "答案", kind="plain", sub="可含时间区间", size=15)
    f.arrow(720, 135, 740, 135)
    f.text(40, 214, "长视频（小时级）额外的两条路线", size=13, color=MUTED, anchor="start", weight=700)
    f.box(40, 228, 400, 58, "记忆", kind="amber", sub="流式读入，把历史压缩进固定大小的记忆", size=15)
    f.box(470, 228, 400, 58, "检索 / agent", kind="pink", sub="先粗看或用字幕定位片段，再细看相关片段", size=15)
    return f


def diffusion_flow():
    f = Fig(900, 320, "扩散模型与 flow matching 的对比", "DDPM 在弯曲的随机路径上预测噪声；flow matching 在直线路径上预测速度")
    f.heading("DDPM 预测噪声，flow matching 预测从噪声到数据的速度", "直线路径让采样所需的步数更少")
    X, Y, W, H = 80, 100, 330, 170
    f.text(X + W / 2, 92, "DDPM：x_t = √ᾱ·x₀ + √(1−ᾱ)·ε", size=13, mono=True)
    f.circle(X + 20, Y + H - 20, 9, fill=GREEN_SOFT, stroke=GREEN)
    f.text(X + 20, Y + H + 10, "数据 x₀", size=12, color=GREEN)
    f.circle(X + W - 20, Y + 30, 9, fill=GRAY_SOFT, stroke=MUTED)
    f.text(X + W - 20, Y + 10, "噪声 ε", size=12, color=MUTED)
    pts = []
    for k in range(41):
        t = k / 40
        px = X + 20 + (W - 40) * t
        py = Y + H - 20 - (H - 50) * t + 28 * math.sin(t * math.pi * 3) * (1 - t * 0.3)
        pts.append((px, py))
    f.poly(pts, color=PINK, sw=2.2)
    f.text(X + W / 2, Y + H + 30, "网络学 ε_θ(x_t, t) ≈ ε，采样常需几十步", size=12.5, color=PINK)
    X2 = 500
    f.text(X2 + W / 2, 92, "flow：x_t = (1−t)·x₀ + t·ε", size=13, mono=True)
    f.circle(X2 + 20, Y + H - 20, 9, fill=GREEN_SOFT, stroke=GREEN)
    f.text(X2 + 20, Y + H + 10, "数据 x₀", size=12, color=GREEN)
    f.circle(X2 + W - 20, Y + 30, 9, fill=GRAY_SOFT, stroke=MUTED)
    f.text(X2 + W - 20, Y + 10, "噪声 ε", size=12, color=MUTED)
    f.arrow(X2 + 28, Y + H - 26, X2 + W - 28, Y + 36, color=ACCENT, sw=2.2)
    f.text(X2 + W / 2 + 40, Y + H / 2 - 10, "v = ε − x₀", size=13, color=ACCENT, mono=True)
    f.text(X2 + W / 2, Y + H + 30, "学速度 v_θ(x_t, t)，采样时沿 −v 走回数据", size=12.5, color=ACCENT)
    f.line(450, 90, 450, 300, color=LINE)
    return f


def vla_arch():
    f = Fig(900, 335, "VLA 的分层结构", "慢速的 VLM 负责理解与规划，快速的动作模块负责高频控制")
    f.heading("VLA：慢的 VLM 想，快的动作头动", "动作表示两条路线：离散 token 自回归，或扩散 / flow 动作头输出连续动作块")
    f.box(40, 108, 170, 64, "相机图像", kind="gray", sub="多视角 + 腕部相机", size=15)
    f.box(40, 196, 170, 64, "语言指令", kind="gray", sub="“把杯子放进水槽”", size=15)
    f.arrow(210, 140, 270, 160)
    f.arrow(210, 228, 270, 200)
    f.box(270, 130, 220, 100, "VLM 主干", kind="blue", sub="理解场景、分解任务（约 1–10 Hz）", size=16)
    f.arrow(490, 180, 550, 180, label="隐变量 / 子任务")
    f.box(550, 130, 170, 100, "动作模块", kind="accent", sub="扩散 / flow，50–200 Hz", size=16)
    f.box(550, 252, 170, 40, "或：动作离散成 token", kind="amber", size=12.5, weight=500)
    f.arrow(720, 180, 770, 180)
    f.box(770, 140, 100, 80, "机器人", kind="green", sub="关节 / 末端位姿", size=15)
    f.path_arrow([(820, 220), (820, 300), (125, 300), (125, 260)], color=GREEN, dash="4 4")
    f.text(470, 322, "执行后的新观测反馈回输入", size=12, color=GREEN)
    return f


FIGS = {
    "vlm-arch": vlm_arch,
    "clip-siglip": clip_siglip,
    "token-count": token_count,
    "mrope": mrope,
    "train-stages": train_stages,
    "video-pipe": video_pipe,
    "diffusion-flow": diffusion_flow,
    "vla-arch": vla_arch,
}
