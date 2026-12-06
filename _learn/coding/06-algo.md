---
title: 常规算法题
dir: coding
order: 6
node: 常规算法（LeetCode Hot 100 难度）
topics: [algo]
lead: 大模型岗位的算法题一般在 LeetCode Hot 100 的难度，考察的是能否快速写出无 bug 的标准解法，并说清复杂度。这一篇按题型整理最常考的模板：链表、树、数组与字符串、二分 / 堆 / 单调栈、动态规划、图。每类给出一两道代表题的完整代码和容易出错的地方。
goals:
  - 对每类题型能说出识别信号和对应模板。
  - 写出反转链表、合并 K 个有序链表、LRU、树的迭代遍历与 LCA。
  - 写出滑动窗口、接雨水、二分边界、Top-K、单调栈的标准实现。
  - 写出 LIS、编辑距离、背包、LCS 的状态转移，以及拓扑排序、Dijkstra、并查集。
sections:
  - {t: "链表：反转、合并 K 个有序链表、相交链表、LRU", id: list}
  - {t: "树：遍历（递归与迭代）、序列化、最近公共祖先", id: tree}
  - {t: "数组与字符串：滑动窗口、双指针、前缀和、接雨水", id: array}
  - {t: "二分、堆（Top-K）、单调栈", id: search}
  - {t: "动态规划：LIS、编辑距离、背包、最长公共子序列", id: dp}
  - {t: "图：BFS/DFS、拓扑排序、最短路、并查集", id: graph}
---

## 链表 {#list}

```python
class ListNode:
    def __init__(self, val=0, nxt=None):
        self.val, self.next = val, nxt

def reverse(head):
    prev = None
    while head:
        head.next, prev, head = prev, head, head.next      # 同时赋值，顺序由右侧先求值保证
    return prev

import heapq
def merge_k(lists):
    heap = [(node.val, i, node) for i, node in enumerate(lists) if node]   # i 用于值相等时打破平局
    heapq.heapify(heap)
    dummy = tail = ListNode()
    while heap:
        _, i, node = heapq.heappop(heap)
        tail.next = tail = node
        if node.next:
            heapq.heappush(heap, (node.next.val, i, node.next))
    return dummy.next

def intersection(a, b):
    p, q = a, b
    while p is not q:                                       # 两指针各走 a+b 的长度后相遇；无交点时同时到 None
        p = p.next if p else b
        q = q.next if q else a
    return p
```

- 合并 K 个链表：堆里放 `(值, 序号, 节点)`，否则值相等时 Python 会去比较节点对象而报错；复杂度 O(N log K)。
- 哑节点（dummy）能统一处理头节点的特殊情况。

### LRU 缓存

```python
from collections import OrderedDict
class LRUCache:
    def __init__(self, capacity):
        self.cap, self.d = capacity, OrderedDict()
    def get(self, key):
        if key not in self.d:
            return -1
        self.d.move_to_end(key)                             # 最近使用的放到末尾
        return self.d[key]
    def put(self, key, value):
        if key in self.d:
            self.d.move_to_end(key)
        self.d[key] = value
        if len(self.d) > self.cap:
            self.d.popitem(last=False)                      # 淘汰最久未使用的（开头）
```

面试官常要求不用 `OrderedDict`：用**哈希表 + 双向链表**，哈希表从 key 找到节点，双向链表维护使用顺序，get 和 put 都是 O(1)。

OJ：[LRU 缓存](/interview/oj/#lru)

## 树 {#tree}

```python
def inorder(root):                       # 迭代中序：一路向左压栈，弹出后转向右子树
    res, st, cur = [], [], root
    while cur or st:
        while cur:
            st.append(cur); cur = cur.left
        cur = st.pop(); res.append(cur.val); cur = cur.right
    return res

def preorder(root):
    res, st = [], [root] if root else []
    while st:
        n = st.pop(); res.append(n.val)
        if n.right: st.append(n.right)               # 先压右再压左，左先出栈
        if n.left: st.append(n.left)
    return res

def postorder(root):                     # 按“根-右-左”遍历再反转，得到“左-右-根”
    res, st = [], [root] if root else []
    while st:
        n = st.pop(); res.append(n.val)
        if n.left: st.append(n.left)
        if n.right: st.append(n.right)
    return res[::-1]

def serialize(root):
    out = []
    def dfs(n):
        if not n:
            out.append("#"); return
        out.append(str(n.val)); dfs(n.left); dfs(n.right)
    dfs(root)
    return ",".join(out)

def deserialize(s):
    it = iter(s.split(","))
    def build():
        v = next(it)
        if v == "#":
            return None
        n = TreeNode(int(v)); n.left = build(); n.right = build()
        return n
    return build()

def lca(root, p, q):
    if root is None or root is p or root is q:
        return root
    l, r = lca(root.left, p, q), lca(root.right, p, q)
    return root if l and r else (l or r)         # 两边都找到：当前节点就是最近公共祖先
```

- 序列化必须记录空节点（`#`），只有前序没法唯一确定一棵树；前序加空标记就可以。
- 二叉搜索树的 LCA 更简单：两个值都小于根就去左子树，都大于就去右子树，否则就是根。
- 递归深度可能很大（退化成链表时），Python 默认递归上限 1000，必要时改迭代。

## 数组与字符串 {#array}

```python
def longest_unique_substring(s):         # 滑动窗口：右指针扩张，出现重复时左指针收缩
    last, left, best = {}, 0, 0
    for right, ch in enumerate(s):
        if ch in last and last[ch] >= left:
            left = last[ch] + 1
        last[ch] = right
        best = max(best, right - left + 1)
    return best

def subarray_sum_k(nums, k):             # 前缀和 + 哈希：和为 k 的子数组个数
    cnt, pre, seen = 0, 0, {0: 1}
    for x in nums:
        pre += x
        cnt += seen.get(pre - k, 0)
        seen[pre] = seen.get(pre, 0) + 1
    return cnt

def trap(h):                             # 接雨水：双指针，较矮的一侧决定水位
    l, r, lmax, rmax, water = 0, len(h) - 1, 0, 0, 0
    while l < r:
        if h[l] < h[r]:
            lmax = max(lmax, h[l]); water += lmax - h[l]; l += 1
        else:
            rmax = max(rmax, h[r]); water += rmax - h[r]; r -= 1
    return water
```

- 滑动窗口的识别信号：“连续子数组 / 子串”加上“最长 / 最短 / 满足条件”，且窗口性质具有单调性（扩张只会更难满足或更容易满足）。
- 前缀和适用于有负数的子数组和问题（滑动窗口要求非负）；`{0: 1}` 表示空前缀，不能漏。
- 接雨水：某位置的水量 = `min(左侧最高, 右侧最高) − 高度`；双指针中较矮一侧的最高值就是瓶颈，可以确定结算。

## 二分、堆、单调栈 {#search}

```python
def lower_bound(a, target):              # 第一个 >= target 的位置；左闭右开区间
    lo, hi = 0, len(a)
    while lo < hi:
        mid = (lo + hi) // 2
        if a[mid] < target:
            lo = mid + 1
        else:
            hi = mid
    return lo

def top_k(nums, k):                      # 大小为 k 的小根堆：O(n log k)
    heap = []
    for x in nums:
        if len(heap) < k:
            heapq.heappush(heap, x)
        elif x > heap[0]:
            heapq.heapreplace(heap, x)
    return sorted(heap, reverse=True)

def daily_temperatures(t):               # 单调栈：栈内下标对应的温度递减
    res, st = [0] * len(t), []
    for i, x in enumerate(t):
        while st and t[st[-1]] < x:
            j = st.pop(); res[j] = i - j  # 找到了 j 右边第一个更高的温度
        st.append(i)
    return res
```

- 二分最容易错在边界：固定一种区间约定（这里是左闭右开），循环条件、更新方式都跟着这个约定。“答案上二分”（最小化最大值、能否在 x 天内完成）是常见变体，关键是判定函数单调。
- Top-K 也可以用快速选择，平均 O(n)，但最坏 O(n²)，且会修改原数组。
- 单调栈的识别信号：“下一个更大 / 更小的元素”“以某个元素为最小值的最大区间”（柱状图最大矩形）。

## 动态规划 {#dp}

```python
import bisect
def lis(nums):                           # 最长递增子序列：O(n log n)
    tails = []                           # tails[i] = 长度为 i+1 的递增子序列的最小结尾
    for x in nums:
        i = bisect.bisect_left(tails, x)
        if i == len(tails): tails.append(x)
        else: tails[i] = x
    return len(tails)

def edit_distance(a, b):
    m, n = len(a), len(b)
    dp = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m + 1): dp[i][0] = i
    for j in range(n + 1): dp[0][j] = j
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            if a[i - 1] == b[j - 1]:
                dp[i][j] = dp[i - 1][j - 1]
            else:
                dp[i][j] = 1 + min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])   # 删、插、换
    return dp[m][n]

def knapsack01(weights, values, cap):
    dp = [0] * (cap + 1)
    for w, v in zip(weights, values):
        for c in range(cap, w - 1, -1):  # 0-1 背包倒序遍历容量，保证每件物品只用一次
            dp[c] = max(dp[c], dp[c - w] + v)
    return dp[cap]

def lcs(a, b):
    dp = [[0] * (len(b) + 1) for _ in range(len(a) + 1)]
    for i in range(1, len(a) + 1):
        for j in range(1, len(b) + 1):
            dp[i][j] = dp[i - 1][j - 1] + 1 if a[i - 1] == b[j - 1] else max(dp[i - 1][j], dp[i][j - 1])
    return dp[-1][-1]
```

- 写 DP 先说清楚四件事：状态的含义、转移方程、初始值、遍历顺序。
- 0-1 背包倒序、完全背包正序，是面试中最常被追问的点。
- 编辑距离与大模型的联系：评测里的字符错误率（CER）、词错误率（WER）就是编辑距离除以参考长度。

## 图 {#graph}

```python
from collections import deque
def topo_sort(n, edges):                 # Kahn 算法：反复取入度为 0 的点
    g, indeg = [[] for _ in range(n)], [0] * n
    for u, v in edges:
        g[u].append(v); indeg[v] += 1
    q = deque(i for i in range(n) if indeg[i] == 0)
    order = []
    while q:
        u = q.popleft(); order.append(u)
        for v in g[u]:
            indeg[v] -= 1
            if indeg[v] == 0: q.append(v)
    return order if len(order) == n else []    # 不足 n 个说明有环

def dijkstra(n, adj, src):               # adj[u] = [(v, w), ...]，边权非负
    dist = [float("inf")] * n; dist[src] = 0
    pq = [(0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist[u]: continue         # 过期的堆元素直接跳过
        for v, w in adj[u]:
            if d + w < dist[v]:
                dist[v] = d + w; heapq.heappush(pq, (dist[v], v))
    return dist

class DSU:
    def __init__(self, n):
        self.p, self.sz = list(range(n)), [1] * n
    def find(self, x):
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]; x = self.p[x]     # 路径压缩（隔代）
        return x
    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a == b: return False
        if self.sz[a] < self.sz[b]: a, b = b, a              # 按大小合并
        self.p[b] = a; self.sz[a] += self.sz[b]
        return True
```

- BFS 求无权图最短路、按层遍历；DFS 用于连通性、回溯、环检测（三色标记）。网格题注意访问标记要在**入队时**打，否则同一格会被多次入队。
- Dijkstra 要求边权非负；有负权用 Bellman-Ford。
- 并查集：路径压缩加按大小合并后，单次操作接近 O(1)；适合动态连通性、岛屿数量、最小生成树（Kruskal）。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
链表：哑节点、三指针反转、堆合并 K 个链表时放 (值, 序号, 节点)、相交链表双指针各走 a+b、LRU = 哈希表 + 双向链表。树：迭代中序“左压栈、弹出转右”，后序用“根右左”反转，序列化要记空节点，LCA 递归“两边都找到即当前节点”。数组：滑动窗口要求单调性，前缀和加 `{0:1}` 处理负数，接雨水双指针按矮的一侧结算。二分固定区间约定，Top-K 用大小为 k 的小根堆，单调栈找下一个更大元素。DP 先说状态、转移、初值、顺序：LIS 用 tails + 二分，编辑距离取删插换最小加一，0-1 背包倒序，LCS 相等时加一否则取较大。图：Kahn 拓扑排序（剩余点说明有环）、Dijkstra 跳过过期堆元素、并查集路径压缩 + 按大小合并。
</div>
