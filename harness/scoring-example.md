# 评分示例

`harness/scoring-example.json` 是人工构造的评分数据包，只用于核对评分公式与独立脚本的一致性，不代表任何真实视频实验结果。它来自单元测试中的手工样例：3 个目标镜头、6 条 A/B 尝试、5 条盲评，其中 1 条 B 组首抽尚未盲评，1 个镜头没有 A 组尝试。

## 复算命令

```bash
node scripts/score.mjs harness/scoring-example.json
```

## 期望结果

| 指标 | A 组 · 原剧本直投 | B 组 · 拆镜输入 |
| --- | --- | --- |
| 首抽命中率 | 1 / 3 = 33.3% | 1 / 3 = 33.3% |
| 首抽已评 / 目标 | 2 / 3 | 2 / 3 |
| 首抽未登记 | 1 | 0 |
| 首抽未盲评 | 0 | 1 |
| 全部尝试命中数 | 1 / 2 | 2 / 4 |
| 至少一次命中的镜头数 | 1 / 3 | 2 / 3 |

合并口径：全部尝试命中 3 / 6；至少一次命中的镜头 3 / 3。

关键点：

- 首抽未登记、未盲评都进入首抽分母，因此两组首抽都是 1/3，而不是按已评样本计算的 1/2。
- B 组第 2 镜的 take 2 命中会增加「全部尝试命中数」与「至少一次命中的镜头数」，但不会改变 take 1 的首抽结果。
- 评分输出末尾固定带小样本提示，不应据此宣称统计显著性。

## JSON 输出

```bash
node scripts/score.mjs harness/scoring-example.json --json
```

JSON 中的 `metrics.byArm.A.firstTake`、`metrics.byArm.B.firstTake` 与手工期望值一致；测试 `test/score-script.test.js` 也会对同一样例做交叉校验。
