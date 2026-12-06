---
title: 手撕 CUDA 与 Triton
dir: coding
order: 4
node: CUDA / Triton（Infra 岗）
topics: [modules]
lead: Infra 岗的手撕题不要求写出最快的 kernel，而是看你是否理解 GPU 的执行模型：线程怎么映射到数据、为什么要合并访存、共享内存 tiling 省掉了什么、归约怎么在 warp 和 block 之间做，以及 FlashAttention 为什么能不存注意力矩阵。这一篇从向量加一路写到简化版 FlashAttention 前向。
goals:
  - 写出向量加、block 内求和归约、按行 softmax 的 CUDA kernel，说清线程索引和同步。
  - 写出共享内存 tiling 的矩阵乘，算出它减少了多少全局内存访问。
  - 用 Triton 写 softmax、RMSNorm 和分块矩阵乘，理解 block 级编程模型。
  - 推导 online softmax，并写出 FlashAttention 前向的分块算法。
sections:
  - {t: "向量加、reduction（求和、softmax）", id: reduce}
  - {t: "共享内存 tiling 的矩阵乘", id: tiling}
  - {t: "Triton 版 softmax / RMSNorm / 融合 matmul", id: triton}
  - {t: "online softmax 与 FlashAttention 前向（简化）", id: flash}
---

## 向量加与归约 {#reduce}

### 向量加

```cpp
__global__ void add(const float* a, const float* b, float* c, int n) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;     // 全局线程编号
    if (i < n) c[i] = a[i] + b[i];                     // 边界检查：最后一个 block 可能有多余的线程
}
// 启动：add<<<(n + 255) / 256, 256>>>(a, b, c, n);
```

相邻线程访问相邻地址，一个 warp（32 线程）的访存合并成少数几次内存事务，这就是**合并访存**。这个 kernel 是访存受限的，性能上限由显存带宽决定。

### block 内求和

```cpp
__global__ void block_sum(const float* x, float* out, int n) {
    __shared__ float s[256];
    int tid = threadIdx.x, i = blockIdx.x * blockDim.x + tid;
    s[tid] = (i < n) ? x[i] : 0.f;
    __syncthreads();
    for (int stride = blockDim.x / 2; stride > 0; stride >>= 1) {   // 树形归约，每轮活跃线程减半
        if (tid < stride) s[tid] += s[tid + stride];
        __syncthreads();
    }
    if (tid == 0) atomicAdd(out, s[0]);                             // 各 block 的部分和再合并
}
```

- 用 `tid < stride` 而不是 `tid % (2*stride) == 0`：前者让活跃线程集中在前几个 warp，避免 warp 分化。
- 最后 32 个元素可以用 **warp shuffle**（`__shfl_down_sync`）在寄存器里归约，不需要共享内存和 `__syncthreads`。
- 跨 block 合并可以用 `atomicAdd`，或者再启动一个 kernel 归约部分和（结果确定，不受原子操作顺序影响）。

### 按行 softmax

每个 block 处理一行：先归约求最大值，再归约求 `Σ exp(x − max)`，最后每个线程写出自己负责的元素。三遍读取可以用 online softmax 合并成两遍（见最后一节）。

```cpp
__global__ void softmax_row(const float* x, float* y, int cols) {
    extern __shared__ float s[];
    const float* row = x + blockIdx.x * cols;
    float m = -INFINITY;
    for (int j = threadIdx.x; j < cols; j += blockDim.x) m = fmaxf(m, row[j]);
    s[threadIdx.x] = m; __syncthreads();
    for (int st = blockDim.x / 2; st > 0; st >>= 1) { if (threadIdx.x < st) s[threadIdx.x] = fmaxf(s[threadIdx.x], s[threadIdx.x + st]); __syncthreads(); }
    m = s[0]; __syncthreads();
    float sum = 0.f;
    for (int j = threadIdx.x; j < cols; j += blockDim.x) sum += __expf(row[j] - m);
    s[threadIdx.x] = sum; __syncthreads();
    for (int st = blockDim.x / 2; st > 0; st >>= 1) { if (threadIdx.x < st) s[threadIdx.x] += s[threadIdx.x + st]; __syncthreads(); }
    sum = s[0];
    for (int j = threadIdx.x; j < cols; j += blockDim.x) y[blockIdx.x * cols + j] = __expf(row[j] - m) / sum;
}
```

注意在读 `s[0]` 之后、复用共享内存之前要再 `__syncthreads()`，否则有线程还没读到最大值就被覆盖。

## 共享内存 tiling 矩阵乘 {#tiling}

```cpp
#define TILE 32
__global__ void matmul(const float* A, const float* B, float* C, int M, int N, int K) {
    __shared__ float As[TILE][TILE], Bs[TILE][TILE];
    int row = blockIdx.y * TILE + threadIdx.y, col = blockIdx.x * TILE + threadIdx.x;
    float acc = 0.f;
    for (int t = 0; t < (K + TILE - 1) / TILE; ++t) {
        int ka = t * TILE + threadIdx.x, kb = t * TILE + threadIdx.y;
        As[threadIdx.y][threadIdx.x] = (row < M && ka < K) ? A[row * K + ka] : 0.f;   // 协作加载一块到共享内存
        Bs[threadIdx.y][threadIdx.x] = (kb < K && col < N) ? B[kb * N + col] : 0.f;
        __syncthreads();
        for (int k = 0; k < TILE; ++k) acc += As[threadIdx.y][k] * Bs[k][threadIdx.x];
        __syncthreads();                                                          // 下一轮覆盖前等所有线程用完
    }
    if (row < M && col < N) C[row * N + col] = acc;
}
```

- **为什么快**：朴素实现中每个输出元素读 `2K` 个数，全局内存访问总量 `2MNK`；tiling 后每个元素从全局内存只被读 `M/TILE` 或 `N/TILE` 次，访问量降为 `2MNK / TILE`，算术强度提高 TILE 倍。
- **两次同步**都不能少：第一次保证整块加载完成，第二次保证所有线程算完再覆盖。
- **bank conflict**：共享内存分 32 个 bank，同一 warp 访问同一 bank 的不同地址会串行化；`Bs[k][threadIdx.x]` 按列连续是无冲突的，转置访问时常给数组加一列 padding（`[TILE][TILE+1]`）。
- 进一步优化：每个线程计算多个输出（寄存器分块）、双缓冲预取下一块、使用 Tensor Core（WMMA / WGMMA）。实际工作中直接用 cuBLAS 或 CUTLASS。

## Triton {#triton}

Triton 的编程单位是**一个程序实例处理一个数据块**，不需要写线程级的索引和同步，编译器负责把块映射到线程、处理共享内存和合并访存。

### softmax

```python
import torch, triton, triton.language as tl

@triton.jit
def softmax_kernel(X, Y, stride, n_cols, BLOCK: tl.constexpr):
    row = tl.program_id(0)                                  # 一个程序处理一行
    cols = tl.arange(0, BLOCK)
    mask = cols < n_cols
    x = tl.load(X + row * stride + cols, mask=mask, other=-float("inf"))
    x = x - tl.max(x, axis=0)
    e = tl.exp(x)
    tl.store(Y + row * stride + cols, e / tl.sum(e, axis=0), mask=mask)

def softmax(x):
    y = torch.empty_like(x)
    softmax_kernel[(x.shape[0],)](x, y, x.stride(0), x.shape[1], BLOCK=triton.next_power_of_2(x.shape[1]))
    return y
```

块大小必须是 2 的幂，用 mask 处理多出的部分；越界位置填 `-inf`，不影响最大值和求和。整行一次读进寄存器，只读写各一次显存，比 PyTorch 分别调用 max、exp、sum、div 少了多次显存往返。

### RMSNorm

```python
@triton.jit
def rmsnorm_kernel(X, W, Y, stride, n_cols, eps, BLOCK: tl.constexpr):
    row = tl.program_id(0)
    cols = tl.arange(0, BLOCK)
    mask = cols < n_cols
    x = tl.load(X + row * stride + cols, mask=mask, other=0.).to(tl.float32)
    rstd = 1 / tl.sqrt(tl.sum(x * x, axis=0) / n_cols + eps)
    w = tl.load(W + cols, mask=mask)
    tl.store(Y + row * stride + cols, (x * rstd * w).to(Y.dtype.element_ty), mask=mask)
```

### 分块矩阵乘（可融合激活）

```python
@triton.jit
def matmul_kernel(A, B, C, M, N, K, sam, sak, sbk, sbn, scm, scn,
                  BM: tl.constexpr, BN: tl.constexpr, BK: tl.constexpr, ACT: tl.constexpr):
    pid_m, pid_n = tl.program_id(0), tl.program_id(1)
    rm = pid_m * BM + tl.arange(0, BM)
    rn = pid_n * BN + tl.arange(0, BN)
    rk = tl.arange(0, BK)
    acc = tl.zeros((BM, BN), dtype=tl.float32)
    for k in range(0, K, BK):
        a = tl.load(A + rm[:, None] * sam + (k + rk)[None, :] * sak, mask=(rm[:, None] < M) & ((k + rk)[None, :] < K), other=0.)
        b = tl.load(B + (k + rk)[:, None] * sbk + rn[None, :] * sbn, mask=((k + rk)[:, None] < K) & (rn[None, :] < N), other=0.)
        acc += tl.dot(a, b)                                   # 编译到 Tensor Core
    if ACT == "silu":
        acc = acc * tl.sigmoid(acc)                           # 融合激活：结果写回前在寄存器里完成
    tl.store(C + rm[:, None] * scm + rn[None, :] * scn, acc.to(C.dtype.element_ty), mask=(rm[:, None] < M) & (rn[None, :] < N))
```

融合的意义在于省掉一次“写出中间结果 → 再读回来”的显存往返。块大小（BM、BN、BK）、warp 数、流水级数用 `@triton.autotune` 在候选配置里自动选择。

## online softmax 与 FlashAttention {#flash}

### online softmax

普通 softmax 要先遍历一遍求最大值，再遍历一遍求和。online softmax 在一遍中同时维护当前最大值 `m` 和以 `m` 为基准的和 `l`：

```text
遇到新元素 x：
  m_new = max(m, x)
  l = l · exp(m − m_new) + exp(x − m_new)
  m = m_new
```

旧的和乘以 `exp(m − m_new)` 就修正到了新的基准。这个修正同样可以用于“加权和”，这正是 FlashAttention 的核心。

### FlashAttention 前向（单头，简化）

```python
def flash_attn_fwd(q, k, v, Br=64, Bc=64):
    # q: [N, d]  k, v: [M, d]；逐块计算，不保存 N×M 的注意力矩阵
    N, d = q.shape
    scale = d ** -0.5
    out = torch.empty_like(q)
    lse = torch.empty(N)
    for i in range(0, N, Br):
        qi = q[i:i + Br] * scale
        m = torch.full((qi.size(0),), -float("inf"))
        l = torch.zeros(qi.size(0))
        acc = torch.zeros(qi.size(0), d)
        for j in range(0, k.size(0), Bc):
            s = qi @ k[j:j + Bc].T                            # [Br, Bc]，只在片上（SRAM）存在
            m_new = torch.maximum(m, s.max(-1).values)
            p = torch.exp(s - m_new[:, None])
            corr = torch.exp(m - m_new)                       # 修正之前累积的结果
            l = l * corr + p.sum(-1)
            acc = acc * corr[:, None] + p @ v[j:j + Bc]
            m = m_new
        out[i:i + Br] = acc / l[:, None]
        lse[i:i + Br] = m + torch.log(l)                      # 保存 logsumexp，反向时重算注意力用
    return out, lse
```

- 显存从 `O(N·M)` 降到 `O(N)`：注意力矩阵只以块的形式在片上存在，从不写回显存。
- 计算量不变（甚至略多），快是因为**减少了显存读写**：注意力是访存受限的。
- 反向传播时不保存注意力矩阵，用保存的 `lse` 按块重算 `P = exp(S − lse)`。
- 因果 mask：完全在对角线上方的块直接跳过，对角块内做 mask。

OJ：[Online Softmax](/interview/oj/#online-softmax) · [FlashAttention 前向](/interview/oj/#flash-attn-fwd) · [Flash-Decoding](/interview/oj/#flash-decoding)

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
线程索引 `blockIdx.x·blockDim.x + threadIdx.x`，加边界检查；相邻线程访问相邻地址实现合并访存。归约：共享内存树形折半（`tid < stride` 避免分化），最后一个 warp 用 shuffle，跨 block 用原子加或二次归约；每次复用共享内存前 `__syncthreads`。tiling 矩阵乘：每块协作加载 A、B 的 TILE×TILE 子块到共享内存，两次同步，全局访存降为 1/TILE，转置访问加 padding 避免 bank conflict。Triton：一个程序处理一块，`tl.load/store` 带 mask，`tl.dot` 用 Tensor Core，融合激活省显存往返，autotune 选块大小。online softmax：`l = l·e^(m−m') + e^(x−m')`。FlashAttention：Q 分块、遍历 K/V 块，用同样的修正更新累加器，最后除以 l，保存 lse 供反向重算，显存 O(N)，快在少读写显存。
</div>
