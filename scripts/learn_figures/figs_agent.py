import math

from lib import *  # noqa: F401,F403


def rag_pipeline():
    f = Fig(900, 330, "RAG 离线建库与在线问答流程", "离线：解析、切块、向量化、建索引；在线：改写、混合检索、重排、生成带引用的答案")
    f.heading("RAG：离线把文档变成索引，在线把问题变成证据", "任何一环出错都会让最终答案出错，评测要分段做")
    f.text(40, 100, "离线建库", size=13, color=MUTED, anchor="start", weight=700)
    xs = [40, 215, 390, 565]
    names = [("解析", "版面 / 表格 / OCR"), ("切块", "结构切 + 父子块"), ("向量化", "embedding + 归一化"), ("建索引", "HNSW / IVF-PQ + BM25")]
    for i, (x, (a, b)) in enumerate(zip(xs, names)):
        f.box(x, 112, 150, 58, a, kind="blue", sub=b, size=15)
        if i < 3:
            f.arrow(x + 150, 141, x + 175, 141)
    f.box(740, 112, 130, 58, "索引 + 元数据", kind="gray", sub="权限 / 版本 / 来源", size=13)
    f.arrow(715, 141, 740, 141)
    f.text(40, 212, "在线问答", size=13, color=MUTED, anchor="start", weight=700)
    names2 = [("改写", "多查询 / HyDE"), ("混合检索", "向量 + BM25，RRF"), ("重排", "cross-encoder + MMR"), ("生成", "引用 / 证据不足拒答")]
    for i, (x, (a, b)) in enumerate(zip(xs, names2)):
        f.box(x, 224, 150, 58, a, kind="accent" if i < 3 else "green", sub=b, size=15)
        if i < 3:
            f.arrow(x + 150, 253, x + 175, 253)
    f.path_arrow([(805, 170), (805, 196), (290, 196), (290, 224)], color=ACCENT, dash="4 4")
    f.text(560, 190, "top 50–200 召回", size=12, color=ACCENT)
    f.note(740, 228, 130, 50, "答案 + [1][2]", kind="green", size=13)
    f.arrow(715, 253, 740, 253)
    return f


def rag_debug():
    f = Fig(900, 300, "RAG 错误答案定位流程", "先看证据是否被检索到，再看给定正确证据时能否答对")
    f.heading("答错了：先查证据，再查生成", "用 Recall@k 和“给定正确上下文（oracle context）的准确率”把瓶颈分到两段")
    f.box(40, 130, 160, 64, "错误答案", kind="pink", size=16)
    f.arrow(200, 162, 250, 162)
    f.box(250, 122, 200, 80, "检索结果里\n有回答所需证据吗？", kind="amber", size=14)
    f.arrow(450, 140, 520, 105, label="没有", color=PINK)
    f.arrow(450, 184, 520, 222, label="有", color=GREEN)
    f.box(520, 76, 350, 60, "检索问题", kind="pink", sub="漏入库 / 没召回 / 被排后 / 切块切断", size=15)
    f.box(520, 192, 350, 60, "生成问题", kind="green", sub="在中间被忽视 / 证据冲突 / 不忠于上下文", size=15)
    f.text(695, 284, "对策：改写与混合检索、重排、切块；首尾放置、引用约束、拒答", size=12.5, color=MUTED)
    return f


def react_loop():
    f = Fig(900, 300, "ReAct 循环", "模型交替输出思考与行动，环境返回观察，直到满足终止条件")
    f.heading("Agent = LLM 在循环里调用工具", "每一轮：思考 → 行动（工具调用）→ 观察（工具结果）写回上下文；终止条件和预算防止死循环")
    f.box(60, 130, 170, 70, "LLM", kind="accent", sub="思考 + 选择行动", size=18)
    f.box(370, 100, 170, 60, "工具调用", kind="blue", sub="JSON 参数", size=15)
    f.box(370, 190, 170, 60, "观察", kind="green", sub="工具返回 / 报错", size=15)
    f.box(660, 130, 200, 70, "环境", kind="gray", sub="搜索 / 代码 / 文件 / API", size=16)
    f.arrow(230, 150, 370, 130)
    f.arrow(540, 130, 660, 155)
    f.arrow(660, 180, 540, 220)
    f.arrow(370, 220, 230, 180)
    f.note(60, 240, 250, 40, "终止：给出答案 / 步数或预算上限", kind="amber", size=12.5)
    f.text(450, 278, "上下文 = 任务 + 历次（思考, 行动, 观察）", size=12.5, color=MUTED)
    return f


def tool_protocol():
    f = Fig(900, 300, "Function Calling 与 MCP 的关系", "MCP 统一了工具的发现与调用协议，模型侧仍是 function calling")
    f.heading("MCP 管“工具从哪来”，function calling 管“模型怎么调用”", "Host 里的 MCP 客户端连接多个 MCP 服务端，把它们的工具转成模型可见的函数定义")
    f.box(40, 110, 200, 150, "", kind="plain")
    f.text(140, 132, "Host（Agent 应用）", size=14, weight=700)
    f.box(60, 148, 160, 44, "LLM", kind="accent", sub="function calling", size=14)
    f.box(60, 204, 160, 44, "MCP 客户端", kind="blue", size=14)
    for i, (name, sub) in enumerate([("MCP 服务端：GitHub", "tools / resources / prompts"),
                                     ("MCP 服务端：数据库", "tools / resources"),
                                     ("MCP 服务端：本地文件", "tools")]):
        y = 100 + i * 62
        f.box(500, y, 300, 50, name, kind="green", sub=sub, size=14)
        f.arrow(220, 226, 500, y + 25, color=BLUE)
    f.text(360, 290, "协议：JSON-RPC，传输 stdio / Streamable HTTP", size=12.5, color=MUTED)
    return f


def context_budget():
    f = Fig(900, 300, "长任务 Agent 的上下文预算", "固定前缀、任务计划、压缩后的历史、最近几轮原文与工具输出摘要")
    f.heading("上下文是预算：固定在前，压缩在中，最近的原文在后", "前缀稳定才能命中 prefix cache；大工具输出落盘只留摘要和句柄")
    segs = [("系统提示 + 工具定义", 190, "gray"), ("任务目标 + 计划", 130, "accent"), ("历史摘要", 150, "blue"),
            ("最近几轮原文", 190, "green"), ("工具输出摘要", 120, "amber")]
    x = 40
    for name, w, k in segs:
        f.box(x, 130, w - 6, 60, name, kind=k, size=13)
        x += w
    f.brace(40, 364, 205, "稳定前缀（可缓存）", color=MUTED)
    f.brace(370, 824, 205, "按轮更新，超预算时压缩最旧的部分", color=MUTED)
    f.note(40, 250, 400, 34, "大结果写文件 / 存外部记忆，只把路径和要点放进来", kind="amber", size=12.5)
    f.note(470, 250, 390, 34, "子 Agent 在独立上下文里干活，只回传结论", kind="blue", size=12.5)
    return f


def guard_layers():
    f = Fig(900, 300, "Agent 的安全与可靠性防线", "预算与循环检测、输入不可信、最小权限与人工确认、状态持久化与可观测性")
    f.heading("可靠性靠多层防线，不靠一句“请小心”", "工具返回的内容一律当数据而非指令；高风险操作必须由权限系统拦截")
    layers = [("预算与循环检测", "步数 / token / 时间上限，重复调用检测", "amber"),
              ("输入不可信", "网页、文件、工具输出里的指令不执行", "pink"),
              ("最小权限 + HITL", "只读默认，写操作和外发需确认", "accent"),
              ("持久化与可观测", "检查点续跑，轨迹日志，成本追踪", "green")]
    for i, (a, b, k) in enumerate(layers):
        f.box(60 + i * 20, 90 + i * 48, 780 - i * 40, 40, f"{a}：{b}", kind=k, size=13.5, weight=500)
    return f


def pass_k():
    f = Fig(900, 320, "pass@k 与 pass^k", "pass@k 随 k 上升，pass^k 随 k 下降；单次成功率 p 相同时两者差距随 k 拉大")
    f.heading("pass@k 看“试 k 次至少成一次”，pass^k 看“k 次都成”", "p 为单次成功率（独立近似）：pass@k = 1 − (1 − p)^k，pass^k = p^k")
    X, Y, W, H = 90, 90, 520, 190
    f.axes(X, Y, W, H, xlabel="k", ylabel="成功率")
    f.curve(lambda k: 1 - (1 - 0.6) ** k, 1, 8, X, Y, W, H, (1, 8), (0, 1.05), color=GREEN, label="pass@k (p=0.6)", lat=3)
    f.curve(lambda k: 0.6 ** k, 1, 8, X, Y, W, H, (1, 8), (0, 1.05), color=PINK, label="pass^k (p=0.6)", lat=3)
    f.box(650, 100, 220, 170, "", kind="plain")
    f.text(760, 128, "怎么用", size=14, weight=700)
    f.text(760, 158, "研究潜力：pass@k", size=12.5)
    f.text(760, 184, "上线可靠性：pass^k", size=12.5)
    f.text(760, 214, "客服、自动化流程", size=12.5, color=MUTED)
    f.text(760, 238, "更关心 pass^k", size=12.5, color=MUTED)
    return f


def agent_train():
    f = Fig(900, 300, "Agent 能力训练流程", "合成任务与环境、采样轨迹、筛选成功轨迹 SFT、多轮 RL")
    f.heading("Agent 训练：先模仿成功轨迹，再在环境里 RL", "工具返回的 token 不算模型的动作，损失要 mask 掉")
    steps = [("任务 + 环境", "合成 / 真实仓库", "gray"), ("采样轨迹", "强模型或当前模型", "blue"),
             ("筛选", "结果验证 + 轨迹检查", "amber"), ("SFT", "成功轨迹", "accent"), ("多轮 RL", "环境奖励", "green")]
    for i, (a, b, k) in enumerate(steps):
        x = 30 + i * 172
        f.box(x, 120, 150, 64, a, kind=k, sub=b, size=15)
        if i < 4:
            f.arrow(x + 150, 152, x + 172, 152)
    f.path_arrow([(805, 184), (805, 232), (275, 232), (275, 188)], color=GREEN, dash="4 4")
    f.text(540, 252, "RL 后的模型继续采样，难度随训练动态更新", size=12.5, color=GREEN)
    return f


FIGS = {
    "rag-pipeline": rag_pipeline,
    "rag-debug": rag_debug,
    "react-loop": react_loop,
    "tool-protocol": tool_protocol,
    "context-budget": context_budget,
    "guard-layers": guard_layers,
    "pass-k": pass_k,
    "agent-train": agent_train,
}
