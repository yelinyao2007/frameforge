# 帧序工坊 · 新 Harness

这套 harness 用于验证「拆镜是否能提高视频模型首抽命中率」的完整本地流程，从任务冻结、A/B 样片登记、盲评到独立复算。它是本次比赛版的验收材料，不复刻旧双工具启动包，也不包含任何外部服务调用。

## 边界

- 不调用付费视频生成 / 转写 / 托管 API，不做自动投递。
- 样片可以留空（只做输入对照）、填写 URL 引用，或填写本地文件名引用；本仓库不上传、不下载、不生成视频。
- 项目数据由本地 API 写入 `.data/projects/` 文件；浏览器 localStorage 只保存最近项目 id，旧版项目 key 仅用于显式迁移。单人本地使用。
- `experiment.freeze.json` 的付费预算固定为 0；如需在外部自行生成样片，费用与合规由操作者自行负责，不属于本 harness 的自动流程。
- 小样本只描述本次实验，不构成统计显著性结论。

## 文件

| 路径 | 作用 |
| --- | --- |
| `harness/contract.md` | 项目 / 镜头 / packet / 样例 / 盲评 / 评分数据字段契约 |
| `harness/experiment.freeze.json` | 冻结实验配置：目标镜头、checks、A/B 登记顺序、预算 0、验收口径 |
| `harness/sample-script.md` | 样例剧本纯文本，可直接粘贴到页面 |
| `harness/sample-project.json` | 已拆好 8 镜、目标镜头为 3 个的样例项目，可直接导入页面 |
| `harness/scoring-example.json` | 人工构造的评分数据包，用于核对评分公式，不代表真实实验结果 |
| `harness/scoring-example.md` | 评分示例的期望输出与复算方法 |
| `harness/templates/attempt-registration.tsv` | 样片登记记录模板（6 条首抽记录） |
| `harness/templates/review-export.template.jsonl` | 盲评 JSONL 导出模板：首行完整 meta + 一条 review 示例 |

## 快速流程

1. 启动页面：在仓库根目录执行 `npm run dev`（同时启动 API 与静态前端），打开 `http://127.0.0.1:4173/src/web/`。也可分别执行 `npm run api` 与 `npm run web`。
2. 导入样例项目：页面顶部「导入项目」选择 `harness/sample-project.json`；或在「剧本与拆镜」粘贴 `harness/sample-script.md` 的正文后整本拆镜。
3. 对照 `experiment.freeze.json` 确认目标镜头是 `shot-sample-01`、`shot-sample-02`、`shot-sample-06`，并确认各镜 checks 与页面一致。实验中不要改目标清单与 checks。
4. 在外部手动获得样片（或留空），按冻结顺序登记 A/B take 1：
   - A 组输入 = 原剧本直投；
   - B 组输入 = 镜头 packet（页面自动生成并冻结快照）。
   - 可用 `templates/attempt-registration.tsv` 做离线登记底稿。
5. 进入「样片与盲评」，开始盲评。页面会打乱顺序、隐藏组别，并临时隐藏登记表、统计与揭晓区，避免组别泄露。
6. 每条盲评按该镜的 checks 逐项判定「通过 / 不通过」；提交最后一条后恢复完整视图。
7. 揭晓对照；在统计区确认目标镜头清单，导出评分数据 JSON 与盲评 JSONL。
8. 用独立脚本复算并核对页面指标：

   ```bash
   node scripts/score.mjs frameforge-score-<项目名>-<后缀>.json
   node scripts/score.mjs frameforge-reviews-<项目名>-<后缀>.jsonl
   ```

9. 把导出文件、输入快照与独立脚本输出一并归档；不要手工改写 `overall` 或 `items`。

## 评分口径

- 首抽：同一镜头、同一组别的 `take = 1`。
- check 全部通过才记 `hit`；任一项不通过或缺少 check 记 `miss`。
- 首抽命中率 = 该组别中实际登记了 take 1 的目标镜头里，首抽为 hit 的镜头数 / 已登记 take 1 的目标镜头数。没有 take 1 的目标镜头计入 `noAttempt`，不进入分母；未盲评进入分母并单独报告。
- B 组首抽命中率是主指标；A 组是同一批评审的对照。
- 另报告「全部尝试命中数」「至少一次命中的镜头数」。
- 目标镜头为空时页面按全部镜头计算；冻结实验应显式勾选目标清单，避免后续加镜改变目标与覆盖口径。

`scripts/score.mjs` 不 import 页面的评分实现，只复用数据校验常量，用独立实现复算同一公式。`harness/scoring-example.json` 用于验证这一点，详见 `harness/scoring-example.md`。

## 异常处理

- 保存冲突：页面按服务端 `revision` / 镜头 revision 拒绝覆盖，显示当前值 / 表单值差异，并提示重新加载对照后再决定是否覆盖。
- 重拆：先显示保留 / 新增 / 移除预览；存在移除时必须确认，匹配到的镜头保留编辑与锁定字段。
- 盲评批次中断：可「稍后继续」；下次开始会重新打乱，未提交的填写不会保存。
- 数据迁移：项目 JSON 导入会先校验 schema、镜头 ID、引用关系；失败时弹窗列出具体错误，不覆盖现有项目。

## 本轮未包含

- 真实付费视频跑批与自动投递；
- 多用户、鉴权、协作与云托管；
- 统计显著性检验；
- 自动视频质量评分模型。checks 由人工盲评填写。
