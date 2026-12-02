# Qoder 开发记录

记录日期：2026-12-02（Asia/Shanghai）
记录范围：帧序工坊 FrameForge · Qoder 比赛版，从基线到可验收版本的实际实现、验证与提交。

> 阅读说明：第 3–6 节保留当时的过程与路径（`src/lib`、`src/web`、`server`、`scripts/serve.mjs`），属于历史记录；`d62ee19` / `8aecc88` 之后目录已迁移为 `shared/`、`frontend/web/`、`backend/`、`frontend/serve.mjs`。当前能力、测试数与验证口径以第 7、8 节为准。

## 1. 来源、角色与基线

- 任务来源：软件开发专家团·项目经理任务书「帧序工坊｜Qoder 比赛版」。
- 实现、自测与文档：Qoder 实现工程师。
- 验收环境：本机 Node.js + headless Chrome + Qoder in-app Browser；所有数据在本地，不调用付费视频 API。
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

### 4.8 前后端分离纵切：本地 API、文件持久化与页面保存队列

> 历史时点：本节路径 `server/`、`src/web/`、`src/lib/` 在 `d62ee19` / `8aecc88` 后已迁移为 `backend/`、`frontend/web/`、`shared/`；本节验证数 52 也已被第 7、8 节取代。

基线：`0b9a319`（已含 B1/B2 与 M1–M4）。本轮没有改写这些领域修复，只新增进程边界与持久化通道。

实现：

- `server/store.mjs`：`.data/projects/<id>.json` 文件持久化；外层保存 `kind / schemaVersion / revision / savedAt / project`；唯一临时文件 + `rename`；项目级串行队列；启动扫描恢复；损坏文件跳过并警告。
- `server/main.mjs`：零依赖 HTTP API；`GET /api/health`、项目列表 / 创建 / GET / PATCH / PUT、初始拆镜、单镜 PATCH、原子重抽、导入、评分；共享 `src/lib` 重新校验；项目 revision 与镜头 revision 双重检查；中文错误信封；CORS 允许列表；只绑定 `127.0.0.1`。
- `src/web/api.js`：页面唯一网络入口；默认 `http://127.0.0.1:8787/api`；`FRAMEFORGE_API_BASE` 覆盖；超时、非 JSON、错误解析。
- `src/web/app.js`：启动改为异步读取 API 项目列表 / 最近项目或新建；API 不可用时显式显示“API 未连接”；项目正文不再写 localStorage；串行保存队列；初始拆镜 / 单镜保存 / 重抽使用专用接口，其他写操作走 PUT；409 拒绝覆盖并提示重新加载；旧 key 迁移入口；剧本草稿在已有镜头时仅保留内存，应用重拆后再写 API。
- `scripts/serve.mjs`：改为只提供 `src/` 白名单；拒绝 `.data`、`server`、`test`、`harness`、`.git`、`package.json` 与 `/api`；不代理 API。
- `scripts/dev.mjs` + `package.json`：`npm run api` / `npm run web` / `npm run dev`；双进程任一退出时停止另一个。
- `test/server.test.js`：临时目录 + 随机端口，覆盖健康 / 创建 / 拆镜 / 编辑锁定 / GET 与列表一致、关闭重启恢复、项目与镜头 409、导入 id 冲突、评分一致、错误码 / 405 / 非法 JSON / CORS、静态路径边界。

纵切过程中发现的真实问题：

- 首次浏览器启动时 API 可被 curl 访问，但页面报告 CORS 失败。原因是成功响应未带 `Access-Control-Allow-Origin`，只有错误分支带。修复为每个允许来源的响应先 `res.setHeader`，并补充成功响应 CORS 断言，防止只测预检。
- 顶部 `hidden` 按钮被 `.btn { display: inline-flex }` 覆盖，导致“重试保存”“迁移本机旧项目”误显示。增加 `[hidden] { display: none !important; }`。

验证：

```text
npm test
tests 52 / pass 52 / fail 0 / duration_ms 256.9214
```

双进程启动器（8788 / 4174，独立数据目录）：

```text
GET /api/health -> 200 {"ok":true,...}
GET /src/web/   -> 200
OPTIONS/GET 预检与成功响应均返回 Access-Control-Allow-Origin: http://127.0.0.1:4174
```

in-app Browser 纵切（`http://127.0.0.1:4173/src/web/`）：

```text
启动：页面显示“本地 API · http://127.0.0.1:8787/api”，服务端 r1，并已由页面经 API 创建空白项目
输入剧本：input 事件经 API PUT 保存到 r2
拆镜：从页面上下文 POST /projects/<id>/split -> 200，revision 3，3 镜；刷新后页面渲染 3 镜
单镜编辑 / 锁定：从页面上下文 PATCH /shots/<id> -> 200，项目 r4，镜头 r2，lockedFields=["subject"]
停止 API -> 重启同一数据目录 -> 刷新页面：服务端 r4，3 镜，首个镜头显示“锁定 1”
localStorage：仅 frameforge.lastProjectId 与待迁移旧 key，没有新的项目正文
```

限制（历史记录）：本节会话中的 in-app Browser 未提供可用的原生视口（`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`），当时只能通过 accessibility 写入与页面上下文 API 核对。该限制已被后续真实 Chrome E2E 补足：第 7 节起 `npm run test:e2e` 使用 CDP 完成点击、表单与刷新级验收，当前 E2E 为 4/4；不应再把该限制当作当前验收能力。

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
| `0b9a319` | M1–M4：严格导入校验、首抽分母、盲评隐私与 JSONL 口径；复现与复测见 4.7 |
| `8da8a26` | 前后端分离纵切：本地 API、文件持久化、页面保存队列、迁移入口、API / 静态测试 |
| `d62ee19` | 文档：前后端分离架构、API 契约与纵切验证 |
| `8aecc88` | 目录分层：`backend/`、`frontend/`、`shared/`，旧 `/src/lib/` 兼容与真实浏览器 E2E |
| `b02175b` | 真实案例元数据清单：只含相对路径、字节数与 SHA-256，不含媒体正文 |
| `fdf162c` | 无预装 Chrome 准备、公开盲评链路夹具与真实案例状态说明 |
| `97c57bc` | 历史候选 / provenance / 不透明媒体路由 / 盲评保存一致性 / 种子与 4 条 E2E；验证见第 8 节 |

所有提交均为正常提交，未使用 amend / force push。远端核对见最终交付报告中的 `git fetch`、`git rev-parse`、`git ls-tree` 实际输出。

## 6. 未覆盖与风险

> 本节保留早期风险口径；其中“没有浏览器自动验收”“in-app Browser 指针不可用”已被第 7、8 节的真实 Chrome E2E 取代。仓库仍不包含真实媒体正文，具体真实素材需由用户通过 `FRAMEFORGE_MEDIA_ROOT` 在本机验收。

- 未进行任何付费视频生成 / API 调用，也没有自动投递；公开仓库没有真实视频样片，本地授权素材只按用户路径读取。
- 早期浏览器烟测使用本地临时脚本与 headless Chrome，不是 `npm test` 的一部分；第 7 节起已有提交到仓库的 `test/e2e/` 真实 Chrome 验收。
- 拆镜为启发式规则，复杂剧本可能需要人工调整；没有语义模型。
- 重拆按归一化原文精确匹配与字符二元组相似度匹配，不做语义理解；大幅改写但语义相同的段落仍可能被视为移除 / 新增。
- 完全重复的原文无法从内容区分，只能按区间距离和出现顺序消歧；这符合确定性要求，但不代表语义归属。
- 预览 token 只校验当前会话中的输入一致性，不持久化待应用预览；刷新或跨标签页更新后会重新载入项目并要求重新预览。
- 盲评为人工填写，没有自动视频质量评分或统计显著性分析。
- 本地 API 无鉴权，只适合绑定 `127.0.0.1` 的本机演示；未验证公网暴露、多用户或反向代理场景。
- 文件锁是单进程内队列；同一数据目录不应同时由多个 API 进程写入。写入未做 fsync，极端断电仍可能丢最后一次写入。
- 已有镜头时，未应用的剧本修改只保留在本页内存，刷新会丢失；这是避免 `source` 偏移失效的有意限制。
- 早期 in-app Browser 会话的原生视口限制属于历史状态；当前真实 Chrome E2E 已完成点击、表单、冲突、离线重试与历史候选盲评验收。
- 模型输入调研中，Runway Gen-4 指南本次返回 403、Veo 文档抓取失败；相关参数与能力结论仍待人工复核，且未做付费生成验证。

## 7. 工程整改：目录分层、测试分组与真实浏览器 E2E

基线：`d62ee19`。保留既有 API 契约、启动命令、页面入口 `/src/web/`、根路径 302、localStorage key、迁移流程与 harness 相对路径语义。

### 7.1 目录与启动

- `src/lib/` → `shared/`；`src/web/` → `frontend/web/`；`scripts/serve.mjs` → `frontend/serve.mjs`；`server/` → `backend/`。
- `scripts/serve.mjs` 改为薄兼容入口，`npm start`、`npm run web` 与 `node scripts/serve.mjs` 均可用。
- 静态服务器映射 `/src/web/` → `frontend/web/`、`/shared/` → `shared/`，并保留 `/src/lib/` 旧路径兼容；根路径仍 302 到 `/src/web/`；仍拒绝 `.data`、`backend`、`test`、`harness`、`.git`、`package.json` 与 `/api`。
- `npm run api` 指向 `backend/main.mjs`；`npm run dev` 同时启动 `backend/main.mjs` 与 `frontend/serve.mjs`。
- 浏览器 import 改为 `../../shared/*.js`；API、测试、评分脚本、fixtures 的 import 同步更新。
- README、架构、设计、API 契约与 harness 文档中的路径引用已更新。

### 7.2 离线保存与重试

页面已加载后 API 离线：

- 保存失败进入“API 未连接”状态，不显示“已保存”；
- 记录 `state.pendingRetry`，保留当前表单 / 本地修改；
- “重试连接”先请求 `/api/health`，成功后重放上次失败写入，而不是调用 `bootstrap()` 丢弃本地编辑；
- 项目 PUT、镜头保存、覆盖保存与重抽失败均登记对应重试动作。

### 7.3 测试分组（历史时点）

下表是 `8da8a26` / `d62ee19` 时点的旧数；`fdf162c` 为 29 / 7 / 19 = 55，当前最终数为 33 / 9 / 22 = 64，见 8.5。

| 命令 | 通过数 |
| --- | --- |
| `npm run test:unit` | 27 |
| `npm run test:integration` | 7 |
| `npm run test:regression` | 18 |
| `npm test` | 52 |
| `npm run test:e2e` | 3 |

集成测试补充：根路径 302、`/src/web/`、`/shared/`、旧 `/src/lib/`、敏感路径拒绝、编码穿越拒绝、项目级与镜头级 409 不覆盖。

### 7.4 真实浏览器 E2E

`test/e2e/` 为零依赖 Chrome DevTools Protocol 实现：系统 Chrome/Chromium + Node 全局 `WebSocket`，`CHROME_PATH` 可覆盖，不使用 Playwright/Puppeteer。每个场景使用临时数据目录、系统分配端口与临时浏览器 profile；失败时把截图、DOM、页面日志写入 `test-results/`。

实际运行（`fdf162c` 时点；当前 4/4 见 8.5）：

```text
npm run test:e2e
Chrome: C:/Program Files/Google/Chrome/Application/chrome.exe
tests 3 / pass 3 / fail 0
```

场景与证据：

1. 载入样例 → 整本拆镜 → 打开首镜 → 点击 `[data-lock="subject"]` → `[data-field="framing"]` 设为 `近景` → 提交 → 刷新；断言锁与景别保留，并核对服务端。截图 `test-results/save-persist-after-reload.png`（镜头工作台可见“已锁定”和“近景”）。
2. 同一项目打开 A/B 两个标签；A 保存主体后，B 用旧 revision 保存；B 显示“保存冲突”与重新加载入口，服务端保留 A 的值且 revision 不推进。截图 `test-results/stale-revision-conflict-tab-b.png`。
3. 页面加载并拆镜后关闭 API；修改主体并保存，显示“API 未连接”和重试按钮；同一端口 / 数据目录恢复 API 后点击重试成功。截图 `test-results/api-offline-save-failure.png`、`test-results/api-offline-retry-success.png`。

### 7.5 CI

`.github/workflows/ci.yml`：Ubuntu + Node 22 + `npm ci` + `browser-actions/setup-chrome`；用 `RUNNER_TEMP` 数据目录与独立端口启动 API / 静态前端，轮询 `/api/health` 与 `/src/web/`；依次运行 unit、integration、regression、e2e；失败上传 `test-results/` 与 API / 前端日志；`always()` 停止后台进程。运行依赖仍为零（仅测试由 CI 安装 Chrome）。

## 8. 冲奖审查后的整改：历史候选、真实素材播放与盲评保存一致性

基线：`fdf162c`（审查时 `npm test` 55/55、E2E 3/3；`harness/scoring-example.json` 复算为 A 组首抽 1/2 = 50%、B 组 1/3 = 33.3%，该样例为人工构造，不代表真实素材效果）。审查确认三项阻塞：真实案例闭环不存在、历史候选无法表达、盲评在镜头 checks 变更后会确定丢失数据。

整改顺序按“历史候选可播放、可盲评、可揭晓、可恢复 + 盲评保存不丢数据”执行；未调用付费生成、未上传/下载媒体、未修改 `harness/real-case/manifest.json` 的原始事实。

### 8.1 盲评保存一致性（P1-4）

先在回归测试中复现失败：B 组登记时冻结 `packetSnapshot.checks`，随后修改 `shot.checks`，按冻结快照提交。修复前实际错误：

```text
✖ 盲评保存：镜头 checks 变更后，按 attempt 的冻结快照提交仍可规范化保存
Error [ProjectValidationError]: 项目数据校验失败（5 项）：
reviews[0].items[0].checkId 不在该 attempt 所属镜头的 checks 中
……
缺少 check：new-check
```

根因：`shared/review.js` 按冻结快照生成 review，但 `shared/model.js::normalizeReview` 只按当前 `shot.checks` 校验；页面在 `submitReview` 后立刻 toast 并推进，没有等待服务端保存，因此界面显示“已记录”而磁盘实际无法写入。

修复：

- `shared/model.js`：review 校验优先使用 `attempt.packetSnapshot.checks`；仅在没有冻结快照（旧 attempt）时回退当前 `shot.checks`。`model.js` 仍不 import `review.js`。
- `frontend/web/app.js`：`handleBlindSubmit` 改为 async，先计算 review，再 `await persist({ quiet: true })`；服务端保存成功后才 toast“已保存”并推进。失败时恢复上一份 `state.project`、保留当前卡片与填写内容、重新启用提交按钮；`blindSubmitting` 防止重复提交。
- `test/regression/blind-review-save.test.js`：覆盖冻结快照路径与旧 attempt 回退路径，并在提交后重新 normalize / 读取，确认 review 仍存在。

### 8.2 历史候选与生成证据（P0-2 / P0-3）

- `Attempt` 新增可选 `attemptMode: "ab" | "historical"`，缺省为 `ab`，旧项目无需迁移。
- `historical` 必须提供非空 `candidateLabel`，`arm/take` 必须为空；不生成 packet 快照，不参与 take 编号冲突检查，也不进入首抽分母。
- `provenance` 支持 `kind: "generated" | "historical" | "input-only" | "unknown"`、`hasGenerationRecord` 及可选 `experimentId/model/modelVersion/seed/runId/budget/actualCost/generationOrder/generatedAt/note`。旧 attempt 缺省为 `unknown + false`；不推断、不补造生成记录。
- `registerAttempt` 支持历史候选；A/B 登记、take 递增与 packet 快照行为保持不变。项目导出、评分 bundle、JSONL meta 与 review 行均包含 `attemptMode/candidateLabel/provenance`。
- `computeMetrics`：`byArm` 与 `combined` 只统计 `attemptMode = "ab"`；新增 `historical: { candidates, reviewed, hits, misses, unreviewed }` 与 `historicalNote`。页面显示“历史候选（不计首抽）”卡片；独立 `scripts/score.mjs` 使用同一口径，空 arm/take 不报错、不进入 A/B 分母。
- 盲评队列只暴露 `blindId/attemptId/shot/checks/sampleKind`，不暴露 `arm/take/candidateLabel/provenance`、文件名或 URL；揭晓后才显示中性标签、来源与“无生成记录”。
- 新增 `test/unit/historical.test.js`、`test/regression/historical-cli.test.js`，覆盖旧 A/B 兼容、历史候选登记 / 隐私、AB 指标隔离、项目 JSON / bundle / JSONL / CLI 四路口径。

### 8.3 本地媒体播放（P0-1）

- `backend/main.mjs` 新增 `GET|HEAD /api/media/:attemptId`；只接受不透明 attempt id，经 `ProjectStore.findAttempt` 反查，只有 `sample.kind = "file"` 可读。
- `sample.value` 只按相对 `FRAMEFORGE_MEDIA_ROOT` 的路径解析；拒绝空段、`.`、`..`、绝对路径、盘符、UNC、NUL；对根与目标做 `realpath` 包含检查，防 symlink 逃逸。
- 只服务已知视频 / 图片扩展名；未知扩展名返回 404，避免素材根目录里的剧本或提示词被当作二进制读取。
- 支持单段 `Range`（`start-end`、`start-`、`-suffix`）、`206`、`Accept-Ranges`、`Content-Range`、`Content-Length`、`416`、`HEAD` 与 CORS；使用 `createReadStream` 流式读取。
- 未配置根目录返回 503 `media_root_unconfigured`；根目录不可读返回 503 `media_root_unavailable`；响应不暴露项目名、arm、take 或文件名。
- `frontend/web/api.js` 增加 `mediaUrl(attemptId)`；盲评卡片对 file 样片使用 `<video controls preload="metadata">`，URL 样片盲评期不显示原地址也不提供打开按钮。
- `test/integration/media.test.js` 用临时素材根与自写假字节覆盖 200 / 三种 Range / 206 / 416 / HEAD / 缺失 / 越界 / 文本文件 / 未配置；仓库不加入任何真实媒体。

### 8.4 真实案例与公开兜底种子

- `scripts/seed-real-case.mjs`（`npm run seed:real`）：读取 `harness/real-case/manifest.json` 的相对路径、字节偏移与 SHA-256，在运行时从本机 `FRAMEFORGE_MEDIA_ROOT` 切片段 4 文本并校验哈希；只把文本写入 `.data`，不打印正文。两个候选 `04.mp4`、`4-1.mp4` 以 `attemptMode = "historical"`、`arm/take = null`、中性标签“历史候选 1/2”“历史候选 2/2”登记，`provenance` 固定为 `historical + hasGenerationRecord=false`。默认拒绝覆盖，`-- --replace` 才重建；只 stat 视频文件大小，不读取、哈希或复制视频正文。
- `scripts/seed-demo.mjs`（`npm run seed:demo`）：基于已提交的 `test/fixtures/review-flow.json` 生成“公开合成夹具 · 非真实生成（盲评演示）”，无本地路径，file 样片转 `none`，明确不声称效果提升。
- 两个种子都经共享 `normalizeProject` 与 `ProjectStore` 写入 `.data`；输出项目 id、入口 `?project=...`、模式与警告。
- 新增 `docs/demo.md` 的两分钟路径（真实本地素材 / 无素材合成兜底），README 与 harness 文档补充媒体路由、历史候选和失败处理。

### 8.5 最终验证（本机实测）

环境：Node.js v24.16.0、Windows x64、Google Chrome 158.0.8127.89。

```text
npm run test:unit        -> tests 33 / pass 33 / fail 0
npm run test:integration -> tests 9 / pass 9 / fail 0
npm run test:regression  -> tests 22 / pass 22 / fail 0
npm test                 -> tests 64 / pass 64 / fail 0 / duration_ms 336.55
npm run test:e2e         -> tests 4 / pass 4 / fail 0 / duration_ms 8461.8291
node test/e2e/assert-run.mjs .tmp/e2e-final.log
                         -> E2E 断言通过：4 个用例全部执行，tests 4 / pass 4 / fail 0
node scripts/score.mjs harness/scoring-example.json
                         -> A 1/2 = 50%（noAttempt=1）；B 1/3 = 33.3%（未盲评=1）；合并仅 A/B
```

第 4 条 E2E 为“历史候选可播放、盲评保存、揭晓与刷新恢复”，使用临时素材根与自写假 MP4 字节（不读取真实素材）：断言盲评期不泄露标签 / 来源 / 文件名，媒体地址为不透明 `/api/media/:attemptId`，页面 Range 返回 206，直接请求返回 `Accept-Ranges` 与 `Content-Range`；全部通过后先写入服务端再推进；揭晓显示中性标签、“历史素材”和“无生成记录”；刷新后 1 条评审与 2 条历史候选仍恢复，页面无异常。截图：`test-results/historical-candidate-reveal.png`。

`seed:real` 临时素材目录 + 临时数据目录实际验证（不提交、不读取真实视频）：

```text
{"revision":1,"shots":1,"attempts":2,"modes":["historical","historical"],"arms":[null,null],"labels":["历史候选 1/2","历史候选 2/2"],"provenance":[["historical",false],["historical",false]]}
{"status":206,"range":"bytes 2-9/24","bytes":8,"body":"ke-mp4-f"}
```

同一临时目录再次执行未带 `--replace` 退出码 1，并提示项目已存在；附加 `--replace` 后重建成功。`seed:demo` 实际输出包含项目 id、入口与“公开合成夹具，不是真实生成；不声称任何效果提升”的警告。

### 8.6 状态更正、限制与下一轮保留

- 本轮实现与验证已落到本地提交 `97c57bc`（未 push）；本文件随后单独提交记录该哈希。
- 当前目录与测试口径以本节为准：`shared/`、`backend/`、`frontend/`、`scripts/`；`33 / 9 / 22 = 64`，E2E `4/4`。
- 历史状态：第 4.8 节 `server/`、`src/web/`、`src/lib/` 路径与 52 项测试是 `8da8a26` 时点；`fdf162c` 为 29 / 7 / 19 = 55、E2E 3/3；第 7.3 节旧表保留用于追溯。
- 历史状态：第 4.8 节 in-app Browser `NATIVE_BROWSER_VIEWPORT_UNAVAILABLE` 是当时会话限制，不代表当前能力；当前由真实 Chrome E2E 完成点击级验收。
- 本轮未纳入自动化：真实 `04.mp4` / `4-1.mp4` 的具体编码与逐帧播放。公开仓库不允许提交媒体，CI / 测试只用假字节验证路由与页面接入；真实文件需由用户设置 `FRAMEFORGE_MEDIA_ROOT` 后在本机按 `docs/demo.md` 验收。该限制不改变历史候选可播放链路的代码与测试结论。
- 仍不调用付费生成、不自动投递、不声称任何效果提升；本轮没有真实生成记录，也未补造。

## 9. 彩排纠偏：默认一镜一题与一键历史候选判定

基线：`d64fded`（本地未 push，另有 `97c57bc` 同样未 push）。本节记录按彩排口径压缩默认演示：真实种子只保留一条镜头、一个历史候选问题；默认一次显示一条候选与「符合 / 不符合」两个按钮，点击即保存，服务端成功后才显示来源。既有持久化、revision、历史候选与 `historical` 统计口径不变。

### 9.1 种子、简化视图与保存语义

- `scripts/seed-real-case.mjs`：新增导出 `SEGMENT4_CHECK`（id `check-seg4-close-up`，文本精确为「叶公抬头看雕龙，这一镜是近景吗？」）与 `createSegment4Shot`；段 4 镜头 checks 从默认 4 项改为唯一 1 项，标题、source 与 duration 9 保持不变。脚本增加 import-safe guard，供单元测试导入而不执行 main；项目 id、两条历史候选、中性标签、`arm/take = null` 与 `hasGenerationRecord=false` 均未改变。
- `frontend/web/app.js`：新增简化模式判定——仅当 attempt 为 `historical` 且所属镜头恰好 1 个 check 时进入。默认视图只渲染一条候选、一个 `.demo-question`、「符合」「不符合」两个按钮；判定前不显示 A/B、take、candidateLabel、provenance、原文件路径 / 文件名，也不渲染 radio、备注、0% 进度或「提交并查看下一条」。
- 一键判定复用 `submitReview` 与 `await persist({ quiet: true })`：`符合 → pass=true`、`不符合 → pass=false`。`demoSubmitting` 阻止重复点击；`await persist` 成功后才写入「已记录：符合 / 不符合」与来源（历史候选标签、「历史素材」、「无生成记录」、原文件名），并按是否还有待判定候选显示「看另一条」，同时提供「返回工作台」「查看揭晓」。
- 保存失败：恢复上一份 `state.project`，不显示已记录或来源，不推进；保留当前视频与 `aria-pressed` 选择，重新启用按钮，重试仍走同一路径。
- 媒体生命周期：仅在 `loadeddata` / `canplay` / `playing` 且 `readyState >= 2`、`videoWidth/videoHeight` 非零后启用判定；HTTP / 解码错误、零尺寸与无片均给出明确文案并禁用按钮；加载中文案不使用百分比。
- 本地视频兜底：`<input type="file" accept="video/*">` 只创建本页 object URL，不显示文件名、不上传、不写库；替换、重渲染与 `pagehide` 时 `revokeObjectURL`；保存成功后提示「本次使用本地视频临时预览；未替换项目登记，刷新后需重选」。
- 高级区：简化视图下方为默认折叠 `<details>`「高级：登记样片与 A/B 实验」，展开后才加载登记表、A/B 盲评、揭晓与统计；不含「历史候选 + 唯一 check」的旧 A/B / 多 check 项目仍直接显示完整界面。
- `frontend/web/styles.css`：新增简化卡片、视频区、两个大按钮、结果与来源、折叠高级区样式；920px 以下改为单列。

### 9.2 测试与 CI

- 新增 `test/unit/demo-review.test.js`（2 项）：段 4 镜头只有唯一精确问题；`pass=true/false` 分别归一化为 hit / miss，且重新 `normalizeProject` 后仍保留。
- `test/e2e/workflow.test.js` 重写为 6 条场景；新增 `generatePlayableWebm`：页面内用 canvas `captureStream(15)` + `MediaRecorder` 生成 WebM VP8/VP9，写入临时素材根，作为真实可解码媒体，不再使用假 MP4 字节冒充可播放证据。
- 新增场景覆盖：一镜一题与判定前隐私、真实 WebM 播放 / 暂停 / 时间推进 / 非零尺寸、一键保存与服务端 hit/pass、来源仅在成功后显示、第二条与揭晓、刷新恢复；无片禁用、本地视频临时播放且不显示文件名、注入 PUT 500 后不显示已记录 / 不前进 / 保留视频与选择 / 重试成功；旧多 check 项目仍可进入完整盲评并逐项提交 4 项 checks。
- `test/e2e/helpers/app.mjs`：新增 `DOM.setFileInputFiles` 文件注入与 CDP `Fetch` 一次性 PUT 500 注入（含 CORS 与超时清理）；`assert-run.mjs` 期望列表与断言更新为 6 个用例；CI 步骤名同步为 `Assert E2E executed 6 cases`。
- 文档：重写 `docs/demo.md` 为默认一镜一题两分钟路径与本地视频兜底；README 更新能力、66 项测试、6 条 E2E 与已知限制；`docs/design.md`、`docs/architecture.md` 同步计数与场景。

### 9.3 最终验证（本机实测）

环境：Node.js v24.16.0、Windows x64、Google Chrome 158.0.8127.89。

```text
npm run test:unit        -> tests 35 / pass 35 / fail 0
npm run test:integration -> tests 9 / pass 9 / fail 0
npm run test:regression  -> tests 22 / pass 22 / fail 0
npm test                 -> tests 66 / pass 66 / fail 0 / duration_ms 330.8321
npm run test:e2e         -> tests 6 / pass 6 / fail 0 / duration_ms 14446.3836
node test/e2e/assert-run.mjs <e2e 日志>
                         -> E2E 断言通过：6 个用例全部执行，tests 6 / pass 6 / fail 0
```

E2E 截图写入 `test-results/`（已忽略）：`simplified-review-reveal.png` 等；运行时 WebM 只写入系统临时目录并在测试结束删除，不进入仓库。本节实现与测试落在本地提交 `93ff2df`（未 push），本文件随后单独提交记录该哈希。

### 9.4 已知限制与未完成项

- 真实 `04.mp4` / `4-1.mp4` 的画面、时间推进、暂停回放与真实编码兼容性仍需测试同学按 `docs/demo.md` 在设置 `<本地授权素材根目录>` 后手工验收；本轮未读取、未复制、未播放真实素材，不能把自动化结论当作真实媒体验收。
- E2E 的运行时 WebM 证明媒体路由、解码与就绪判定链路可用，但不等于真实 MP4 / H.264 的浏览器兼容性；二者编码不同。
- 简化视图只适用于「historical + 镜头唯一 check」；混合 A/B、多 check 或普通项目仍走完整评审界面。本地视频只是当前页面临时预览，刷新后必须重选，且不改变项目登记。
- 本轮仍未调用付费生成、未补造生成记录、未上传或外发任何素材，也未 push。
