---
title: 手撕传统 ML 与 SQL
dir: coding
order: 5
node: 传统 ML 与数据
topics: [algo]
lead: 不少大模型岗位的笔试仍会考传统机器学习和 SQL：用 numpy 写逻辑回归、K-Means，不调库算 AUC 和 NDCG，写交叉验证时避免数据泄漏，以及用窗口函数算留存和 Top-N。这些题不难，但细节（数值稳定、并列处理、泄漏）最容易丢分。
goals:
  - 用 numpy 写出逻辑回归（含数值稳定）与 K-Means，并说出收敛与初始化的要点。
  - 不调库实现 AUC（含并列处理）与 NDCG@k。
  - 写出不泄漏的 KFold 交叉验证流程。
  - 用窗口函数写出排名、Top-N、次日留存等 SQL。
sections:
  - {t: "逻辑回归（梯度下降）、K-Means、AUC、NDCG", id: ml}
  - {t: "KFold 交叉验证（防泄漏）", id: kfold}
  - {t: "SQL：窗口函数、留存、Top-N", id: sql}
---

## 逻辑回归、K-Means、AUC、NDCG {#ml}

### 逻辑回归

```python
import numpy as np

def sigmoid(z):
    out = np.empty_like(z, dtype=float)
    pos = z >= 0
    out[pos] = 1 / (1 + np.exp(-z[pos]))                  # 分正负两支计算，避免 exp 溢出
    ez = np.exp(z[~pos]); out[~pos] = ez / (1 + ez)
    return out

def logreg_fit(X, y, lr=0.1, epochs=1000, l2=1e-3):
    n, d = X.shape
    w, b = np.zeros(d), 0.0
    for _ in range(epochs):
        p = sigmoid(X @ w + b)
        gw = X.T @ (p - y) / n + l2 * w                   # 交叉熵对 w 的梯度：Xᵀ(p − y)/n
        gb = (p - y).mean()
        w -= lr * gw; b -= lr * gb
    return w, b

def logloss(X, y, w, b):
    z = X @ w + b
    return np.mean(np.logaddexp(0, z) - y * z)            # = −[y log p + (1−y) log(1−p)]，数值稳定
```

梯度形式 `(p − y)·x` 很简洁，是 sigmoid 与交叉熵配合的结果。特征要先标准化，否则不同尺度的特征让梯度下降收敛很慢；偏置项不做正则。

### K-Means

```python
def kmeans(X, k, iters=100, seed=0):
    rng = np.random.default_rng(seed)
    C = X[[rng.integers(len(X))]]                         # k-means++ 初始化：后续中心按距离平方的概率选取
    for _ in range(1, k):
        d2 = ((X[:, None] - C[None]) ** 2).sum(-1).min(1)
        C = np.vstack([C, X[rng.choice(len(X), p=d2 / d2.sum())]])
    for _ in range(iters):
        labels = ((X[:, None] - C[None]) ** 2).sum(-1).argmin(1)        # 分配：最近的中心
        newC = np.array([X[labels == j].mean(0) if (labels == j).any() else C[j] for j in range(k)])   # 空簇保留旧中心
        if np.allclose(newC, C):
            break
        C = newC
    return C, labels
```

- 目标是最小化簇内平方和，每一步（分配、更新）都不会让目标变大，所以一定收敛，但只是局部最优；多次随机初始化取最好的一次。
- k-means++ 初始化显著减少坏的局部最优。
- k 的选择：肘部法、轮廓系数。

### AUC

AUC 等于“随机取一个正样本和一个负样本，正样本得分更高的概率”。按排名公式计算，复杂度 O(n log n)：

```python
def auc(y, score):
    order = np.argsort(score, kind="mergesort")
    s = np.asarray(score)[order]
    ranks = np.empty(len(s))
    i = 0
    while i < len(s):                                     # 并列的得分取平均排名
        j = i
        while j + 1 < len(s) and s[j + 1] == s[i]:
            j += 1
        ranks[i:j + 1] = (i + j) / 2 + 1
        i = j + 1
    r = np.empty(len(s)); r[order] = ranks
    y = np.asarray(y)
    n_pos, n_neg = y.sum(), len(y) - y.sum()
    return (r[y == 1].sum() - n_pos * (n_pos + 1) / 2) / (n_pos * n_neg)
```

正样本的排名之和减去正样本之间的组合数 `n_pos(n_pos+1)/2`，剩下的就是“正样本排在负样本之上”的对数。**并列**的样本对应该记 0.5，取平均排名恰好实现了这一点。

### NDCG@k

```python
def ndcg_at_k(rels, k):
    # rels: 按模型排序后的真实相关度列表
    def dcg(r):
        r = np.asarray(r, dtype=float)[:k]
        return ((2 ** r - 1) / np.log2(np.arange(2, len(r) + 2))).sum()
    ideal = dcg(sorted(rels, reverse=True))
    return dcg(rels) / ideal if ideal > 0 else 0.0
```

增益有两种写法：`rel` 或 `2^rel − 1`（后者更强调高相关度），面试时说明用哪种。位置折扣 `1/log2(i+1)`，位置从 1 开始。

OJ：[计算 AUC](/interview/oj/#auc)

## KFold 交叉验证 {#kfold}

```python
def kfold_indices(n, k, seed=0):
    idx = np.random.default_rng(seed).permutation(n)
    folds = np.array_split(idx, k)
    for i in range(k):
        val = folds[i]
        train = np.concatenate([folds[j] for j in range(k) if j != i])
        yield train, val

def cv_score(X, y, k, fit, predict, metric):
    scores = []
    for tr, va in kfold_indices(len(X), k):
        mu, sd = X[tr].mean(0), X[tr].std(0) + 1e-8      # 预处理统计量只用训练折计算
        model = fit((X[tr] - mu) / sd, y[tr])
        scores.append(metric(y[va], predict(model, (X[va] - mu) / sd)))
    return np.mean(scores), np.std(scores)
```

**泄漏**的常见来源：

- 在划分之前对全量数据做标准化、填充缺失值、特征选择、过采样（SMOTE）——验证折的信息进入了训练。所有预处理都要**在每一折内部只用训练折拟合**。
- 同一个用户、同一个会话、同一篇文档的多条样本被分到训练和验证两边：用 **GroupKFold** 按组划分。
- 时间序列用随机划分：用未来预测过去。要按时间顺序划分（滚动或扩展窗口）。
- 分类不平衡时用 **StratifiedKFold** 保持每折的类别比例。
- 用交叉验证调超参数后，再用同一个交叉验证分数报告效果会偏乐观：需要嵌套交叉验证或单独的测试集。

## SQL {#sql}

### 窗口函数与 Top-N

```sql
-- 每个类别销量前 3 的商品
SELECT category, product, sales
FROM (
  SELECT category, product, sales,
         ROW_NUMBER() OVER (PARTITION BY category ORDER BY sales DESC) AS rn
  FROM product_sales
) t
WHERE rn <= 3;
```

- `ROW_NUMBER`：并列也给不同的名次（1, 2, 3）；`RANK`：并列同名次、之后跳号（1, 1, 3）；`DENSE_RANK`：并列同名次、不跳号（1, 1, 2）。题目说“并列都算”时用 `DENSE_RANK` 或 `RANK`。
- 窗口函数不能直接写在 `WHERE` 里，要包一层子查询或 CTE。
- 累计和、移动平均：`SUM(x) OVER (PARTITION BY user ORDER BY dt ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)`；前后行：`LAG / LEAD`。

### 次日留存

```sql
-- 每天新增用户的次日留存率
WITH first_day AS (
  SELECT user_id, MIN(login_date) AS d0
  FROM logins GROUP BY user_id
)
SELECT f.d0,
       COUNT(DISTINCT f.user_id) AS new_users,
       COUNT(DISTINCT l.user_id) * 1.0 / COUNT(DISTINCT f.user_id) AS d1_retention
FROM first_day f
LEFT JOIN logins l
  ON l.user_id = f.user_id AND l.login_date = DATE_ADD(f.d0, INTERVAL 1 DAY)
GROUP BY f.d0
ORDER BY f.d0;
```

- 用 `LEFT JOIN` 保留没有回访的用户，分母才正确；分子用 `COUNT(DISTINCT l.user_id)`，NULL 不计数。
- 整数除法会得到 0，乘以 `1.0` 或 `CAST` 成小数。
- 日期函数在不同数据库里写法不同（MySQL 的 `DATE_ADD`、PostgreSQL 的 `d0 + INTERVAL '1 day'`、Hive 的 `date_add(d0, 1)`），面试时说明方言即可。
- 连续登录 N 天：用 `login_date − ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date)` 得到分组键，连续的日期会落在同一组。

<div class="ln-box ln-box--key" markdown="1">
<span class="ln-box__title">面试速答</span>
逻辑回归：sigmoid 分正负计算防溢出，梯度 `Xᵀ(p−y)/n`，损失用 `logaddexp(0, z) − yz`，特征先标准化。K-Means：k-means++ 初始化，交替分配与更新，单调收敛到局部最优，空簇要处理。AUC：秩和公式 `(Σ正样本秩 − n₊(n₊+1)/2) / (n₊n₋)`，并列取平均秩。NDCG：`Σ(2^rel−1)/log2(i+1)` 除以理想排序的 DCG。交叉验证：预处理只在训练折拟合，按组（GroupKFold）、按时间、分层划分防泄漏，调参与报告分开。SQL：Top-N 用 `ROW_NUMBER() OVER (PARTITION BY … ORDER BY …)` 包子查询，注意 ROW_NUMBER / RANK / DENSE_RANK 的并列区别；留存用首日表 LEFT JOIN 次日登录，分子分母都 DISTINCT，注意整数除法。
</div>
