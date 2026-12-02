# Qoder 开发记录

记录日期：2026-12-02（Asia/Shanghai）
记录范围：帧序工坊 FrameForge · Qoder 比赛版，从基线到可验收版本的实际实现、验证与提交。

## 1. 来源、角色与基线

- 任务来源：软件开发专家团·项目经理任务书「帧序工坊｜Qoder 比赛版」。
- 实现、自测与文档：Qoder 实现工程师。
- 验收环境：本机 Node.js + headless Chrome；所有数据在本地，不调用付费视频 API。
- 目标远端：`origin` = `git@github.com:yelinyao2007/frameforge.git`。
- 基线：远端 `main` 的 `9e73d4b`（`Remove legacy dual-tool harness startup package`）。旧双工具 harness 启动包已在该提交移除；本轮从业务需求重新实现，没有从 Git 历史恢复、复制或改写旧代码 / 文案。
- 本地工作副本：`frameforge-qoder`（与目标仓库同源，项目内文件只使用相对路径）。

## 2. 需求冻结与决策

按任务书确定：

- 产品：把剧本拆成可独立生成视频的镜头，提高首抽命中率；支持编辑、锁字段、单镜重抽、真实样片 A/B 盲评。
- 非目标：付费视频 API、自动投递、服务器 / 数据库 / 多用户 / 鉴权、复刻旧 harness。
- 硬约束：零 npm 依赖、原生 HTML/CSS/ESM、Node 内置模块、离线优先、localStorage + 项目 JSON、中文界面与文档、正常提交。

实际技术决策：

1. 共享核心库 `src/lib` 同时被浏览器、Node 测试、独立评分脚本使用；无构建步骤。
2. 拆镜使用确定性规则与原文偏移，重复文本用 `start/end` 消歧；重拆可复现。
3. 所有修改返回新项目对象；保存使用 `expectedRevision` 乐观并发，冲突返回字段差异。
4. 重抽与重拆保留 `lockedFields`；重拆先预览、移除必须确认。
5. B 组 packet 使用 `manual-text` profile，登记时冻结 packetSnapshot；A 组使用整本剧本原文。
6. 盲评批次不显示组别、登记表、统计与揭晓区，避免从其他区域推断 A/B。
7. 独立评分脚本不 import 页面评分实现，独立复算同一公式。
8. 零付费调用；样片可留空，只验证输入对照流程。
9. 整本重拆按原文内容匹配：先配对所有精确原文，再按字符二元组 Dice 相似度配对不低于 0.72 的近似原文；数字区间不单独构成匹配，只用于重复原文的距离消歧。
10. 重拆预览生成稳定 token，应用必须携带 `expectedPreviewToken`；缺失或过期均拒绝写入，过期时附最新预览。页面在预览 / 应用前冲刷剧本 debounce，项目任何变更后清除待应用预览并提示重新预览。

## 3. 实现过程

### 3.1 工程、数据模型与拆镜引擎

提交：`b6cbeaa` `feat: 搭建零依赖工程、项目数据模型与确定性拆镜引擎`

- `package.json`、`.gitignore`、`scripts/serve.mjs`（本地静态服务器，重定向 `/` 到 `/src/web/`，防止路径穿越）。
- `src/lib/ids.js`、`src/lib/model.js`：Project / Shot 契约、字段定义、默认 checks、归一化 / 校验、JSON 解析与序列化、目标镜头解析。
- `src/lib/split.js`：场标题、段落、对白、动作、句末标点、超长切分、90 字镜头分组、字段推导、标题生成。
- `test/split.test.js`：空剧本、多场景偏移、重复文本、长动作、对白主体、确定性。

实现中修正：

- `node --test test` 会被当作模块加载，改为 `node --test \"test/*.test.js\"`。
- 长动作初次阈值 110 字符导致测试只出 1 镜，调整为 90。
- 纯对白镜头主体被误判为「林夏开口」，改为优先取说话人。
- 标题原按 16 字直接截断，会截出「…才推」这样的半句；改为 20 字 + 省略号。

### 3.2 编辑、锁定、重抽、packet

提交：`63509d1` `feat: 实现镜头编辑、字段锁定、单镜重抽与模型输入 packet 编译`

- `src/lib/editing.js`：保存 revision+1 + history、冲突差异、锁定校验、重抽、整本重拆预览 / 应用、目标镜头、参考资产、删除未盲评样例。
- `src/lib/packet.js`：`manual-text` profile、提示词拼装、引用资产过滤、警告、packet 文件名。
- `test/editing.test.js`、`test/packet.test.js`、`test/roundtrip.test.js`。

### 3.3 样片、盲评、评分与独立脚本

提交：`e656db7` `feat: 实现样片登记、盲评、评分导出与独立复算脚本`

- `src/lib/review.js`：A/B 登记、take 编号、packetSnapshot、种子洗牌、隐藏组别、完整 checks 校验、评分、评分数据包 / JSONL、揭晓数据。
- `scripts/score.mjs`：支持评分数据包、项目 JSON、JSONL；独立实现公式。
- `test/review.test.js`、`test/score-script.test.js`。
- 修正：评分数据包的目标镜头在 `rules.targetShotIds`，独立脚本增加从 attempts 推断目标的回退；测试手工样例 A 组首抽 1/3 与脚本一致。

### 3.4 中文单页应用

提交：`e967df5` `feat: 完成中文单页工作台与三块交互入口`

- `src/web/index.html`：真实入口、三块视图、导入 / 导出 / 新建、保存状态、确认 / 详情对话框、toast。
- `src/web/styles.css`：深色电影感主题、响应式、动效降级。
- `src/web/app.js`：状态、localStorage、事件委托、剧本拆镜、重拆预览、镜头编辑 / 锁 / 冲突 / 重抽、packet 复制下载、样片登记、盲评批次隔离、揭晓、统计、目标清单、导出。
- `src/web/favicon.svg`：本地图标，避免额外网络请求。
- 浏览器烟测中发现并修正揭晓表列宽溢出：合并盲样 / 时间列，并为半宽面板设置可换行表格。

### 3.5 Harness

提交：`429a615` `docs: 新增冻结实验配置、样例项目与评分模板`

- `harness/experiment.freeze.json`：3 个目标、逐镜 checks、A/B 登记顺序、预算 0、验收口径。
- `harness/sample-script.md`、`harness/sample-project.json`：8 镜样例，目标 `shot-sample-01/02/06`。
- `harness/scoring-example.json` / `.md`：人工构造的 3 镜评分样例与期望值，用于公式核对。
- `harness/templates/attempt-registration.tsv`、`review-export.template.jsonl`。
- 验证：`node scripts/score.mjs harness/scoring-example.json` 得到 A/B 首抽均 1/3 = 33.3%，与手工预期一致；模板 JSONL 可被脚本解析。

### 3.6 模型输入质量修复

提交：`7ebfdec` `fix: 分离画面 prompt 与生成参数并补充模型输入说明`

- `src/lib/packet.js`：`buildPrompt` 只保留主体、动作、场景、景别、运镜、光线、风格、备注；空槽位直接省略，不再输出「（未填写）」；时长、画幅不再进入 prompt。必填画面字段为空仍产生 warnings。
- 负向提示为空时改为条件式 warning：目标模型支持 `negativePrompt` 时可补充，不支持时（如 Runway Gen-4）可忽略。
- 新增 `formatPacketParameters(packet)`，从 packet 自身生成 `4s · 16:9 · manual-text v1` 形式的参数摘要；`src/web/app.js` 在复制 prompt 按钮上方展示该摘要，并说明参数需在外部模型中设置。packet JSON 结构与字段未变。
- `test/packet.test.js`：覆盖无占位符、空槽位省略、必填为空仍 warning、prompt 不含时长 / 画幅、`packet.parameters` 不变、参数摘要可从 packet 取得。
- 文档：更新 `harness/contract.md`、`docs/design.md`、`docs/harness.md`、`README.md`；新增 `docs/model-input-notes.md`，区分事实 / 推断 / 待验证，记录 Runway Gen-4、Kling、Veo 与已停服的 Sora。
- 调研证据限制：Kling 与 Sora 官方页面本次可读取；Runway Gen-4 页面返回 HTTP 403，Veo 参考页抓取失败。两节保留任务提供的官方链接并标记为待再次人工复核，未写成已独立验证。

## 4. 验证记录

环境：Node.js v24.16.0（Git Bash 实测）、headless Chrome 158.0.8127.89、Windows x64。

### 4.1 单元 / 集成测试

命令：

```bash
npm test
```

结果：`tests 32`、`pass 32`、`fail 0`（`0242dba` 时点；本次质量修复新增 1 条后为 33，见 4.5）。覆盖拆镜、编辑 / 冲突 / 锁、重拆、packet、样片 / 盲评 / 指标、JSON 往返、独立评分脚本，以及 harness 样例项目 / 冻结配置 / 评分示例一致性。

### 4.2 浏览器真实入口烟测

启动 `node scripts/serve.mjs`，在 headless Chrome 中操作真实页面（1440×1000），验证：

- 载入样例 → 整本拆镜：8 镜、2 个场景；
- 镜头工作台：列表、编辑器、packet 均渲染；
- 编辑主体、锁定后重抽：表单先保存 r1→r2，再重抽到 r3；锁定值保留，出现 3 条历史；
- 登记 A / B 各 1 条 take 1；
- 盲评：4 项 checks；盲评时登记表 / 统计 / 组别均隐藏；提交 2 条后恢复；
- 统计：B / A 首抽均 12.5%（目标 8 镜中 1 镜有 take 1 命中；小样本提示正常）；
- 揭晓：2 条 A/B 对照；
- 刷新：localStorage 恢复项目；无未捕获异常、无 console.error，favicon 404 已修复。

结果：32 / 32 项检查通过；临时烟测脚本和截图位于被忽略的本地目录，未纳入提交。

### 4.3 导出、独立复算与导入往返

同一浏览器会话继续验证：

- 导出项目 JSON：8 镜 / 2 样例 / 2 盲评；
- 下载 packet JSON：4 checks；
- 导出评分数据 JSON 与盲评 JSONL：2 行均可解析；
- `node scripts/score.mjs <导出的评分数据>`：退出码 0，输出 B 组首抽 `1/8 = 12.5%`，与页面一致；
- 新建项目清空 → 用导出的项目 JSON 走页面导入确认 → 恢复 8 镜与 2 条盲评；
- 刷新后仍存在。

结果：16 / 16 项检查通过。

### 4.4 评分示例复算

```bash
node scripts/score.mjs harness/scoring-example.json
```

结果：A / B 首抽均 `1/3 = 33.3%`；A 组全部尝试命中 1/2，B 组 2/4；合并命中 3/6；带小样本提示。该样例为人工构造，不代表真实视频结果。

### 4.5 模型输入质量修复复测

环境与 4.1 相同，实际命令与输出：

```text
npm test
tests 33 / pass 33 / fail 0 / duration_ms 141.424
```

headless Chrome 真实交互复测（1440×1000）：

```text
参数摘要显示在复制按钮之前：4s · 16:9 · manual-text v1
prompt 不含「（未填写）」、时长、画幅；parameters 保留 durationSec / aspectRatio
空负向提示 warning 含「支持负向提示」「Runway Gen-4」「可忽略」
RESULT 9/9 checks passed
EVENTS exceptions=0 consoleErrors=0 logErrors=0
```

原有全量浏览器烟测回归：`RESULT 32/32 checks passed`，异常 / console / log error 均为 0。
导出导入回归：`RESULT 16/16`；页面与独立脚本的 B 组首抽率均为 `1/8 = 12.5%`。

临时烟测脚本与截图仍位于 Git 忽略目录，不随仓库分发。

### 4.6 B1 / B2 重拆匹配与预览失效修复

先在被 Git 忽略的 `.tmp` 目录写最小复现脚本 `repro-resplit.mjs`，修复前实际运行并保存输出，确认两个阻断缺陷：

```text
=== B1：移走首场后重拆 ===
预览 counts： { total: 1, keep: 1, add: 0, remove: 1 }
预览 items： 移除第二场；保留项为旧第一场，sourceChanged: true
apply ok： true
应用后镜头： id=shot-3ac5fa664856（旧第一场），quote 已替换为第二场原文
第二场原文被保留为镜头 id=shot-3ac5fa664856（期望 shot-29618f5658fe）
ID/字段是否仍属于第二镜：否（B1 错配）
残留 attempt：1 [attempt-9123a8130d5e → shot-29618f5658fe]
validateProject： [{"path":"attempts[1].shotId","message":"引用了不存在的镜头"}]
normalizeProject 失败： 项目数据校验失败（1 项）

=== B2：预览后项目变化再应用 ===
预览 token： undefined
无 token 应用是否成功： true
是否返回 stale-preview： 否
携带旧预览 token 应用：
  ok = true , code = (none)
  预览时 counts = { total: 2, keep: 2, add: 0, remove: 0 }
  实际应用 counts = { kept: 1, added: 0, removed: 1 }
  stale 时是否写入： 是（B2 静默应用）
```

修复后同一复现脚本输出：

```text
B1 预览 counts： { total: 1, keep: 1, add: 0, remove: 1, removedAttempts: 1, removedReviews: 1 }
B1 保留项：existingId=shot-5dd6d8738ed6, matchType=exact
B1 应用后：
  id=shot-5dd6d8738ed6（第二场），quote 完全一致，revision r2
  无悬挂 attempt / review：0 / 0（保留镜头的样例与盲评仍在）
  validateProject：通过
  normalizeProject：通过
  preview/apply 一致： {total:1,keep:1,add:0,remove:1,removedAttempts:1,removedReviews:1}
B2 预览 token： resplit-v1-e3d9e68085bdd626
B2 无 token 应用： false missing-preview-token
B2 镜头 revision 变化后旧 token： false stale-preview，返回新 token，未写入
B2 剧本变化后旧 token： false stale-preview，预览由 keep 2 变为 keep 1 / remove 1，未写入
B2 token 匹配时应用： true，镜头数 2
```

实现：

- `src/lib/editing.js`：归一化原文后先做精确一对一匹配；剩余项按字符二元组 Dice 相似度匹配，阈值 0.72；相似度相同再按区间距离、旧镜头顺序、新草稿顺序消歧。移除镜头时先删其 attempts，再删这些 attempts 的 reviews；预览计数增加 `removedAttempts / removedReviews`，移除项增加 `attemptCount / reviewCount`、保留项增加 `matchType / similarity`。
- 同一构建逻辑生成预览与应用计划。token 覆盖 `scriptText`、rules 的 revision / profile / 目标、镜头 id / revision / 标题 / 场景 / source / 字段 / 锁定 / 引用 / checks、attempts 与 reviews 的引用关系；格式 `resplit-v1-<16 hex>`。`applyResplit` 缺少 token 返回 `missing-preview-token`，不匹配返回 `stale-preview` 并附最新预览，均不写入；应用结果经 `normalizeProject` 校验后返回。
- `src/web/app.js`：预览 / 应用前冲刷剧本 debounce；预览 DOM 持有当前 token；剧本输入及镜头保存、重抽、参考资产、样片登记、盲评提交、目标调整、删除样例、项目改名等变更都会清除待应用预览并提示重新预览；应用期间禁用按钮、防止重入，成功后清空预览。
- 测试：新增 `test/resplit.test.js` 5 条，覆盖移走首场保留第二场、区间重叠但文本不同、重复原文消歧、依赖清理与规范化、token 稳定 / 缺失 / 过期 / 结果变化；`test/editing.test.js` 原有重拆用例改为显式携带 token。

复测：

```text
npm test
tests 38 / pass 38 / fail 0 / duration_ms 225.5022
```

headless Chrome 真实页面（1440×1000）：

```text
拆镜防抖与重拆预览烟测：25/25 checks passed
全量交互回归：RESULT 32/32 checks passed
EVENTS exceptions=0 consoleErrors=0 logErrors=0
导出 / 导入 / 独立复算回归：RESULT 16/16，页面与脚本 B 组首抽率均为 1/8 = 12.5%
```

临时复现、烟测脚本与截图仍位于 Git 忽略目录，不随仓库分发。

### 4.7 M1–M4 导入校验、首抽分母、盲评隐私与 JSONL 口径修复

先在 Git 忽略目录复现四项问题：

```text
M1：5 类非法项目全部 ACCEPT
M2：3 个目标、A/B 仅 shot1 有 take1 时，页面/评分包均为 A 0/3、B 1/3
M3：盲评项字段包含 take 与 sample，URL 样片值直接进入队列
M4：旧 JSONL 只有评审行，CLI targets=1，与页面 targets=3 不一致
```

修复后同一复现脚本：

```text
M1：5 类非法项目全部 REJECT，错误路径定位到 review item / overall / shot source / referenceIds
M2：页面与评分包 CLI 均为 A 0/1（noAttempt=2、unreviewed=1）、B 1/1（noAttempt=2）
M3：盲评项字段为 blindId/attemptId/shotId/shotTitle/sampleKind/checks，take 与 sample 均不存在
M4：JSONL 首行 meta + review；CLI targets=3；bundle / 项目 JSON / JSONL 三种输入结果一致
```

实现：

- `src/lib/model.js`：校验 source quote 与偏移一致、referenceIds 存在；review items 必须与 attempt 所属镜头 checks 完全一致，拒绝重复 / 额外 / 缺失 checkId，显式 overall 必须等于推导值。
- `src/lib/editing.js`：已有盲评的镜头拒绝修改 checks（`checks-locked-by-review`）。
- `src/lib/review.js`：首抽分母改为实际登记 take 1 的目标镜头数，noAttempt 单独统计；盲评队列不再返回 take / sample 值；JSONL 先导出自描述 meta。
- `scripts/score.mjs`：同步分母；解析 meta + reviews，校验 target / attempt 引用与重复；旧格式保持兼容并标注推断口径。
- `src/web/app.js`：统计显示原始 hits/total 与 noAttempt / unreviewed / 目标总数；逐镜头表只列目标；盲评卡只显示中性样片状态，URL 通过无 href 按钮回查项目后安全打开。

验证：

```text
npm test
tests 45 / pass 45 / fail 0

M2/M3 headless Chrome（1440×1000）
RESULT 34/34 checks passed
EVENTS exceptions=0 consoleErrors=0 logErrors=0
```

无 attempt 目标复算（3 个目标，A/B 仅 shot1 take1，A 未盲评、B 命中）：

```text
页面 / bundle / 项目 JSON / JSONL：
A = 0/1 = 0%（目标 3，noAttempt 2，未盲评 1）
B = 1/1 = 100%（目标 3，noAttempt 2，未盲评 0）
```

## 5. 提交记录

| 提交 | 说明 |
| --- | --- |
| `9e73d4b` | 基线：移除旧双工具 harness 启动包（远端既有） |
| `b6cbeaa` | 零依赖工程、数据模型、确定性拆镜引擎 |
| `63509d1` | 镜头编辑、锁定、单镜重抽、packet |
| `e656db7` | 样片登记、盲评、评分导出、独立复算 |
| `e967df5` | 中文单页工作台与三块交互入口 |
| `429a615` | 冻结实验配置、样例项目与评分模板 |
| `e71b5bc` | harness 一致性测试（样例、冻结配置、评分示例） |
| `75f2979` | harness 数据契约说明 |
| `0242dba` | `README.md`、`docs/design.md`、`docs/harness.md`、本记录 |
| `7ebfdec` | 画面 prompt / 生成参数分离、负向 warning 条件化、模型输入调研与测试 |
| `74a88fd` | B1/B2：内容感知重拆、移除依赖清理、稳定预览 token 与页面防漂移；复现与复测见 4.6 |

所有提交均为正常提交，未使用 amend / force push。远端核对见最终交付报告中的 `git fetch`、`git rev-parse`、`git ls-tree` 实际输出。

## 6. 未覆盖与风险

- 未进行任何付费视频生成 / API 调用，也没有自动投递；仓库内没有真实视频样片。
- 浏览器烟测使用本地临时脚本与 headless Chrome，不是 `npm test` 的一部分，未随仓库分发。
- 拆镜为启发式规则，复杂剧本可能需要人工调整；没有语义模型。
- 重拆按归一化原文精确匹配与字符二元组相似度匹配，不做语义理解；大幅改写但语义相同的段落仍可能被视为移除 / 新增。
- 完全重复的原文无法从内容区分，只能按区间距离和出现顺序消歧；这符合确定性要求，但不代表语义归属。
- 预览 token 只校验当前会话中的输入一致性，不持久化待应用预览；刷新或跨标签页更新后会重新载入项目并要求重新预览。
- 盲评为人工填写，没有自动视频质量评分或统计显著性分析。
- 单项目 localStorage 存储，受浏览器容量限制；大量 packetSnapshot 时需依赖 JSON 备份。
- 模型输入调研中，Runway Gen-4 指南本次返回 403、Veo 文档抓取失败；相关参数与能力结论仍待人工复核，且未做付费生成验证。
