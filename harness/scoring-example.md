# 评分示例

`harness/scoring-example.json` 是人工构造的评分数据包，只用于核对评分公式与独立脚本的一致性，不代表任何真实视频实验结果。它来自单元测试中的手工样例：3 个目标镜头、6 条 A/B 尝试、5 条盲评，其中 1 条 B 组首抽尚未盲评，1 个镜头没有 A 组尝试。

## 复算命令

```bash
node scripts/score.mjs harness/scoring-example.json
```

## 期望结果

| 指标 | A 组 · 原剧本直投 | B 组 · 拆镜输入 |
| --- | --- | --- |
| 首抽命中率（原始 hits / total） | 1 / 2 = 50% | 1 / 3 = 33.3% |
| 首抽已评 / 已登记首抽 | 2 / 2 | 2 / 3 |
| 首抽未登记 take 1（noAttempt） | 1 | 0 |
| 首抽未盲评 | 0 | 1 |
| 目标镜头总数 | 3 | 3 |
| 全部尝试命中数 | 1 / 2 | 2 / 4 |
| 至少一次命中的镜头数 | 1 / 3 | 2 / 3 |

合并口径：全部尝试命中 3 / 6；至少一次命中的镜头 3 / 3。

关键点：

- A 组第 2 镜没有 take 1，计入 `noAttempt`，不进入 A 组首抽分母，因此 A 是 1/2，而不是 1/3。
- B 组首抽未盲评仍进入分母：已评首抽 1 命中 / 已登记首抽 3，同时单独报告 `unreviewed = 1`。
- B 组第 2 镜的 take 2 命中会增加「全部尝试命中数」与「至少一次命中的镜头数」，但不会改变 take 1 的首抽结果。
- 评分数据包、项目 JSON 与含 meta 的 JSONL 使用同一分母；旧格式 JSONL 仅能按评审记录推断，不能替代完整分母。
- 评分输出末尾固定带小样本提示，不应据此宣称统计显著性。

## JSON 输出

```bash
node scripts/score.mjs harness/scoring-example.json --json
```

JSON 中的 `metrics.byArm.A.firstTake`、`metrics.byArm.B.firstTake` 与手工期望值一致；测试 `test/regression/score-script.test.js` 也会对同一样例做交叉校验。
