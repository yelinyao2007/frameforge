# Harness 使用与验收

本文件说明如何用 `harness/` 做一次可复算的 A/B 首抽对照，以及如何核对页面与独立评分脚本。所有步骤仅在本机进行。

## 1. 实验配置

字段级契约见 `harness/contract.md`。`harness/experiment.freeze.json` 是本轮冻结配置：

- 实验：`frameforge-qoder-sample-01`
- profile：`manual-text` v1
- 样例项目：`harness/sample-project.json`（8 镜，其中 3 个目标镜头）
- 目标：`shot-sample-01`、`shot-sample-02`、`shot-sample-06`
- 每目标每组要求：take 1 一条
- A/B 登记顺序：逐目标先 A 后 B，共 6 条
- 盲评：打乱顺序、隐藏组别；页面批次进行时隐藏登记表 / 统计 / 揭晓区
- 预算：`paidVideoCalls = 0`、`paidApiSpendCny = 0`
- 验收：完整 checks、页面 / 独立脚本复算一致、带小样本提示

冻结配置中的 checks 与样例项目镜头 checks 一致（默认 4 项：主体、动作、场景光线、画面伪影）。实验开始后不再改目标或 checks。

## 2. 本地步骤

### 2.1 启动与载入

```bash
npm run dev
```

打开 `http://127.0.0.1:4173/src/web/`，进入「剧本与拆镜」。`npm run dev` 同时启动默认 `127.0.0.1:8787` 的 API 与默认 `127.0.0.1:4173` 的静态前端；项目数据写入 `.data/projects/`。也可分别执行 `npm run api` 与 `npm run web`。

- 方式 A：「导入项目」选择 `harness/sample-project.json`；
- 方式 B：复制 `harness/sample-script.md` 的纯文本，粘贴后整本拆镜，并按冻结配置勾选目标镜头。

确认顶部 `目标 3 镜`、`rules r1`。

### 2.2 保存实验输入

在镜头工作台逐镜检查：

- 主体 / 动作 / 场景是否准确；
- 景别、运镜、光线、风格、时长、画幅是否满足拍摄意图；
- 对白、道具与连续性是否写入 notes；
- 需要固定的字段先锁定，再重抽未锁定字段。

packet 的 `prompt` 只含画面内容，空的画面槽位会被省略；时长、画幅与 profile 版本在 `parameters` 中，页面会在「复制 prompt」按钮上方显示参数摘要（如 `5s · 16:9 · manual-text v1`）。在外部模型生成样片前，必须按该摘要手动设置参数；prompt 本身不含时长或画幅。负向提示独立为 `negativePrompt`，目标模型不支持时（如 Runway Gen-4）可忽略对应 warning。

B 组样片登记时，packet 会被冻结进 attempt；之后即使继续编辑镜头，已登记样片的输入不变。冻结实验期间建议不改字段，避免 A/B 输入不对应同一版剧本。

### 2.3 外部获得样片

本 harness 不调用任何付费视频 API，也不自动投递。样片有三种记录方式：

- `none`：不填样片，只验证输入侧对照流程；
- `url`：填写外部样片的 http(s) 地址，仅作引用；盲评期不显示、不打开，揭晓后才可查看；
- `file`：填写相对于 `FRAMEFORGE_MEDIA_ROOT` 的路径（如 `b-shot01-take1.mp4`）；盲评期经本机不透明媒体路由 `/api/media/:attemptId` 播放，不上传、不复制、不显示文件名。未设置素材根目录时返回明确 503。

`harness/templates/attempt-registration.tsv` 是离线底稿，列与页面字段对应。需要真实视频时，由操作者在外部工具中自行生成；本仓库不承担调用、费用或合规流程。

### 2.4 登记 A/B take 1

按冻结顺序，在「样片与盲评」登记：

| 顺序 | 组别 | 输入 |
| --- | --- | --- |
| 1 | A | 整本剧本原文 |
| 2 | B | 本镜 packet prompt |
| … | … | 对 3 个目标镜头重复 |

同镜同组 take 从 1 递增；重复编号会被拒绝。登记后表格显示组别、take、样片引用和盲评状态。

### 2.5 盲评

点击「开始盲评（打乱顺序）」后：

- 只显示盲样、镜头标题、中性样片状态与 checks；不显示文件名、URL、take、candidateLabel、provenance 或 A/B 字样；
- 组别、登记表、统计与揭晓区隐藏；
- URL 样片不显示原地址也不提供打开按钮，只提示“揭晓后可查看”；
- `file` 样片使用指向不透明媒体路由的 `<video controls>`，可拖动进度条；
- 每条必须逐 check 选择通过 / 不通过，可加备注；
- 提交后先等服务端保存成功，再提示“已保存”并推进；失败保留当前卡片，允许重试，不显示“已记录”。
- 提交最后一条后恢复完整视图。

不要根据镜头标题或样片状态猜测组别；如果需要严格外部盲评，可由第二位评审人操作，或只把盲评卡片截图交给评审人。

### 2.6 揭晓与统计

完成后在「揭晓对照」查看 A/B 与结果。统计区显示：

- B 组首抽命中率（主指标）与 A 组对照，均显示原始 `hits / total`；
- 首抽已评 / 已登记首抽；
- 首抽未登记 take 1（noAttempt）、首抽未盲评与完整目标镜头总数；
- 全部尝试命中数；
- 至少一次命中的镜头数；
- 仅列目标镜头的逐镜头首抽对照；
- 如果项目含 `attemptMode = "historical"` 的候选，另显示「历史候选（不计首抽）」卡片，含候选 / 已评 / 命中 / 未命中 / 未评；
- 小样本提示。

目标清单必须保持 3 个；取消勾选会提升 rules revision，并改变目标集合与 noAttempt / 首抽分母，冻结实验不应发生。

历史候选只用于“同一镜头的已有样片也能匿名盲评与揭晓”，不证明 A/B、顺序或首抽。它们没有 `arm/take`，不进入 AB 首抽或合并分母；揭晓后才显示中性候选标签、来源与 `provenance`。真实案例路径见 `docs/demo.md`。

## 3. 导出与独立复算

统计区提供：

- 「导出评分数据 JSON」：`frameforge-score-*.json`，含项目元信息、目标清单、镜头 checks、attempts、reviews；
- 「导出盲评 JSONL」：`frameforge-reviews-*.jsonl`，首行是完整 meta（目标、shots、attempts），随后每行一条评审，含组别、items、overall；
- 「复制复算命令」：显示对应 `node scripts/score.mjs <文件>`。

独立脚本支持评分数据包、项目 JSON、JSONL：

```bash
node scripts/score.mjs frameforge-score-<项目名>-<后缀>.json
node scripts/score.mjs frameforge-reviews-<项目名>-<后缀>.jsonl
node scripts/score.mjs frameforge-score-<项目名>-<后缀>.json --json
```

脚本不 import 页面评分实现，评分逻辑在 `scripts/score.mjs` 内独立编写；只复用项目归一化 / 校验常量和 `SMALL_SAMPLE_NOTE`。页面指标与脚本输出应一致，若不一致，以导出的 attempts / reviews 为准排查。

## 4. 评分公式

```text
target = rules.targetShotIds（为空时取全部镜头）
abAttempts = attempts 中 attemptMode == "ab"（旧数据缺省视为 ab）
firstTake(arm, shot) = abAttempts 中 arm 相同且 take == 1 的唯一记录
hit(review) = review.overall == "hit" 且所有 items.pass == true

denominator(arm) = target 中实际存在 firstTake 的镜头数
rate(arm) = Σ denominator 中 firstTake 为 hit 的镜头数 / denominator(arm)

historical = attempts 中 attemptMode == "historical"
historical 只统计 candidates / reviewed / hits / misses / unreviewed，
不进入 denominator(arm)、不进入 combined。
```

覆盖字段：

- `total`：该组实际登记了 take 1 的目标镜头数，也是首抽分母；
- `attempted`：等于 `total`；
- `reviewed`：首抽已提交评审的镜头数，是 `total` 的子集；
- `unreviewed`：有首抽但未盲评；
- `noAttempt`：目标镜头中没有 take 1，不计入分母；
- `misses`：已评但未命中。

完整目标清单长度单独记录为 `targets.total`；页面同时显示原始 `hits / total` 与 `noAttempt / unreviewed / 目标总数`，避免只看百分比误读覆盖度。

全部尝试与镜头的辅助指标：

- 全部尝试命中数 = 该组所有已评 attempt 中 hit 数；
- 至少一次命中的镜头数 = target 中有任意 hit attempt 的镜头数。

示例见 `harness/scoring-example.md`，可用下列命令核对：

```bash
node scripts/score.mjs harness/scoring-example.json
```

期望 A 组 1/2 = 50%（1 个目标无 A 首抽，noAttempt=1），B 组 1/3 = 33.3%（1 条首抽未盲评）；该示例是人工构造，不代表真实实验结果。评分数据包、项目 JSON 与含 meta 的 JSONL 应复算出相同结果；旧格式 JSONL 仍可解析，但只能按已评审记录推断，CLI 会标注其局限。

## 5. 记录与归档

建议归档：

- 冻结配置的 commit 哈希；
- 导入的项目 JSON（实验前后各一份）；
- 导出的评分数据 JSON 与 JSONL；
- `node scripts/score.mjs` 的完整输出；
- 样片引用清单（URL 或相对 `FRAMEFORGE_MEDIA_ROOT` 的路径）；
- 操作者、日期、环境（浏览器 / Node 版本）；
- 若含历史候选，记录其 `candidateLabel / provenance`；没有生成记录时明确写“无生成记录”，不要补造。

不要手工修改 `overall`、`items`、attempt 的组别或 take；否则无法与页面 / 脚本复算结果对应。

## 6. 失败处理

- **保存冲突**：停止批量操作，重新加载最新镜头，对照差异后决定是否覆盖；不要强行覆盖未确认的他人编辑。
- **重拆提示移除**：取消重拆，检查原文与目标结构；如确认移除，需在预览中明确点击「确认移除并应用重拆」。
- **盲评中断**：点击「稍后继续」会放弃当前未提交填写，下次重新打乱；已提交的评审保留。
- **盲评保存失败**：页面保留当前卡片并提示“本轮盲评未记录，请重试”；恢复 API 或处理冲突后再提交。不要把失败提示当作已记录。
- **媒体不可播放**：检查 `FRAMEFORGE_MEDIA_ROOT` 是否在 API 进程中设置、文件是否在根目录内、扩展名是否为已知视频格式；503 / 404 不会影响已有评审数据。
- **导入失败**：按弹窗指出的路径修复 JSON；不要用过期的项目副本覆盖当前数据。
- **指标异常**：先检查目标清单、take 编号、评审是否覆盖全部 checks；再用独立脚本复算。

## 7. 小样本声明

本 harness 默认 3 个目标镜头、每目标每组 1 条首抽，属于小样本流程验收。即使全部命中，也只能描述本次实验，不能推断统计显著性。页面与独立脚本输出均带同一提示。
