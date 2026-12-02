# Qoder 开发记录

记录日期：2026-12-02（Asia/Shanghai）
记录范围：帧序工坊 FrameForge · Qoder 比赛版，从基线到可验收版本的实际实现、验证与提交。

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

限制：本会话的 in-app Browser 未提供可用的原生视口（`NATIVE_BROWSER_VIEWPORT_UNAVAILABLE`），点击类操作无法执行。因此上述“输入剧本”使用 accessibility 值写入，“拆镜 / 单镜编辑”使用页面上下文 API 写入后刷新核对；完整按钮点击与表单保存仍需在可用视口或历史 headless Chrome 烟测环境中重跑。该限制不改变 API / 持久化测试结果，但不能替代完整 UI 点击验收。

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

所有提交均为正常提交，未使用 amend / force push。远端核对见最终交付报告中的 `git fetch`、`git rev-parse`、`git ls-tree` 实际输出。

## 6. 未覆盖与风险

- 未进行任何付费视频生成 / API 调用，也没有自动投递；仓库内没有真实视频样片。
- 浏览器烟测使用本地临时脚本与 headless Chrome，不是 `npm test` 的一部分，未随仓库分发。
- 拆镜为启发式规则，复杂剧本可能需要人工调整；没有语义模型。
- 重拆按归一化原文精确匹配与字符二元组相似度匹配，不做语义理解；大幅改写但语义相同的段落仍可能被视为移除 / 新增。
- 完全重复的原文无法从内容区分，只能按区间距离和出现顺序消歧；这符合确定性要求，但不代表语义归属。
- 预览 token 只校验当前会话中的输入一致性，不持久化待应用预览；刷新或跨标签页更新后会重新载入项目并要求重新预览。
- 盲评为人工填写，没有自动视频质量评分或统计显著性分析。
- 本地 API 无鉴权，只适合绑定 `127.0.0.1` 的本机演示；未验证公网暴露、多用户或反向代理场景。
- 文件锁是单进程内队列；同一数据目录不应同时由多个 API 进程写入。写入未做 fsync，极端断电仍可能丢最后一次写入。
- 已有镜头时，未应用的剧本修改只保留在本页内存，刷新会丢失；这是避免 `source` 偏移失效的有意限制。
- 当前 in-app Browser 指针视口不可用，纵切只完成启动、输入、刷新渲染与 API 写入/恢复核对，没有完成按钮点击级 UI 回归。历史 headless Chrome 烟测结果属于旧版本，不等同于本轮完整 UI 验证。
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

### 7.3 测试分组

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

实际运行：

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
