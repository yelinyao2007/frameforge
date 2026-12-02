# 帧序工坊 · 设计说明

## 1. 目标与非目标

目标：把一段中文剧本拆成可独立投喂视频模型的镜头；每个镜头可编辑、锁定字段、单独重抽；用真实样片的盲评比较「A 原剧本直投」与「B 拆镜输入」的首抽命中率。

非目标与边界：

- 不调用付费视频生成 / 转写 / 托管 API，不做自动投递。
- 不做公网服务、数据库、多用户或鉴权；本地 API 只绑定 `127.0.0.1`。
- 不复刻旧双工具启动包，也不依赖任何 npm 包。
- 不把人工盲评包装成自动质量模型；小样本只做描述。

## 2. 架构

```text
浏览器（frontend/web）
  index.html + styles.css + app.js + api.js
        │  /src/web/、/shared/ 由静态服务映射
        │  fetch JSON
        ▼
backend/main.mjs  (API，默认 127.0.0.1:8787)
  ├── 共享核心（shared，纯 ESM，无 DOM）
  │     model / split / editing / packet / review / ids
  └── backend/store.mjs
        └── .data/projects/<id>.json（唯一持久化权威）

frontend/serve.mjs  (静态前端，默认 127.0.0.1:4173)
  └── 只提供 frontend/web/ 与 shared/；/src/lib/ 旧路径兼容；不代理 /api

scripts/serve.mjs   静态服务器薄兼容入口
scripts/score.mjs   独立评分脚本（不依赖页面评分实现）
test/{unit,integration,regression,e2e}/  node --test
```

浏览器不再把项目正文写入 localStorage。页面只保存最近项目 id，并保留旧 `frameforge.project.v1` 的读取入口用于显式迁移。

核心库同时被浏览器与 Node 使用：

| 模块 | 责任 |
| --- | --- |
| `shared/model.js` | schema 常量、字段定义、默认 checks、创建 / 归一化 / 校验、JSON 解析与序列化 |
| `shared/split.js` | 确定性拆镜、原文偏移、字段推导、标题生成 |
| `shared/editing.js` | 保存、revision 冲突、锁定、重抽、整本重拆预览 / 应用、目标镜头、资产、删除样例 |
| `shared/packet.js` | `manual-text` profile 的 packet 编译、警告、引用资产过滤、文件名 |
| `shared/review.js` | 样片登记、盲评队列、提交盲评、指标、评分数据包 / JSONL、揭晓数据 |
| `shared/ids.js` | 随机 ID、短 ID、ISO 时间 |

所有领域修改操作返回新对象，不原地修改传入项目；API、页面、测试与独立评分脚本共用同一数据契约。进程边界、revision 与失败策略详见 `docs/architecture.md`，接口详见 `docs/api-contract.md`。

## 3. 数据契约

### Project

```json
{
  "schemaVersion": 1,
  "id": "project-…",
  "name": "项目名",
  "scriptText": "剧本原文",
  "rules": { "revision": 1, "profileId": "manual-text", "targetShotIds": [] },
  "shots": [],
  "assets": [],
  "attempts": [],
  "reviews": [],
  "createdAt": "ISO",
  "updatedAt": "ISO"
}
```

约定：

- `rules.targetShotIds` 为空时，评分按全部镜头计算；冻结实验应显式写入目标清单。
- 目标镜头变化提升 `rules.revision`，packet 会记录该 revision。
- 所有 `id` 在项目内全局唯一；导入时校验引用。

### Shot

```json
{
  "id": "shot-…",
  "revision": 1,
  "title": "第一场｜…",
  "source": { "quote": "原文片段", "start": 14, "end": 54 },
  "sceneLabel": "清晨·旧公寓客厅",
  "fields": {
    "subject": "", "action": "", "scene": "",
    "framing": "中景", "camera": "固定机位",
    "lighting": "自然日光", "style": "写实电影感",
    "durationSec": 5, "aspectRatio": "16:9",
    "negative": "…", "notes": ""
  },
  "lockedFields": [],
  "checks": [{ "id": "check-subject", "label": "主体外观与剧本一致" }],
  "status": "draft",
  "history": [{ "revision": 1, "fields": {}, "changedAt": "ISO", "reason": "拆镜生成" }],
  "referenceIds": []
}
```

- `source.start / end` 是相对 `scriptText` 的字符偏移，`quote` 必须等于该区间原文；重复文本靠偏移消歧。
- `fields` 的 11 个键由 `FIELD_DEFS` 统一定义；`checks` 每个镜头至少一条且 id 不重复。
- `revision` 每次保存、重抽、重拆导致 source 变化时 +1；`history` 记录修订后的字段快照与原因。
- `lockedFields` 在重抽与重拆保留时不被覆盖。

### Packet

```json
{
  "shotId": "shot-…",
  "shotRevision": 3,
  "rulesRevision": 1,
  "profileId": "manual-text",
  "prompt": "单个连续镜头，一镜到底…",
  "negativePrompt": "…",
  "referenceIds": [],
  "parameters": {
    "durationSec": 4,
    "aspectRatio": "16:9",
    "profileVersion": 1
  },
  "checks": [{ "id": "check-subject", "label": "…" }],
  "warnings": []
}
```

`manual-text` profile 只组装可复制的文本提示与参数，不绑定任何具体厂商。`prompt` 仅包含画面内容（主体、动作、场景、景别、运镜、光线、风格、备注），空槽位省略且不输出占位符；时长、画幅与 profile 版本只进入 `parameters`。页面在复制 prompt 前展示参数摘要，避免用户漏设模型参数。警告用于提示缺失必填画面字段、时长 / 画幅越界、负向提示为空、缺少 checks、偏移不一致、引用资产已不存在等；警告不阻止编译。各模型输入差异见 `docs/model-input-notes.md`。

### Attempt

```json
{
  "id": "attempt-…",
  "shotId": "shot-…",
  "attemptMode": "ab",
  "arm": "A",
  "take": 1,
  "candidateLabel": "可选；历史候选必填",
  "source": "登记时固化的实际输入",
  "sample": { "kind": "none" },
  "provenance": {
    "kind": "generated",
    "hasGenerationRecord": true,
    "experimentId": "可选",
    "model": "可选",
    "modelVersion": "可选",
    "seed": "可选",
    "runId": "可选",
    "generationOrder": 1,
    "note": "可选"
  },
  "packetSnapshot": {},
  "createdAt": "ISO"
}
```

- `attemptMode` 为 `ab | historical`；旧项目缺省按 `ab` 读取。
- `ab`：`arm` 只能是 `A` 或 `B`，`take` 为大于等于 1 的整数；同镜同组 take 不可重复。A 组 source 为整本剧本原文；B 组 source 为 packet prompt，并冻结 packetSnapshot。
- `historical`：`arm` / `take` 必须为空，`candidateLabel` 必填且中性（如“历史候选 1/2”）；不进入首抽与 A/B 合并指标，不要求 packetSnapshot。
- `provenance.kind` 为 `generated | historical | input-only | unknown`；旧 attempt 缺省为 `unknown + hasGenerationRecord=false`。`seed` 可为字符串或数字，`generationOrder` 为正整数；不得伪造生成记录。
- `sample.kind` 为 `none | url | file`；样片只做引用，不上传、不自动打开、不下载。`file` 值必须是相对于 `FRAMEFORGE_MEDIA_ROOT` 的路径，由媒体路由按不透明 attempt id 读取。

### Review

```json
{
  "attemptId": "attempt-…",
  "blindId": "盲样-…",
  "items": [{ "checkId": "check-subject", "pass": true, "note": "可选" }],
  "overall": "hit",
  "reviewedAt": "ISO"
}
```

提交时必须覆盖该镜全部 check（不多、不少），`overall` 由页面重算，不能手工提交。每个 attempt 只能有一份评审。

## 4. 确定性拆镜

输入输出：

```text
splitScript(scriptText, { now })
  → { shots, warnings, scenes }
```

步骤：

1. 识别场标题：`第N场`、`场景N`、`内景 / 外景`、`INT / EXT`、`【…】`。场标题保留为 `sceneLabel`。
2. 按空行分段落，再按行 / 句末标点拆成最小叙事单元；识别对白 `角色：台词`、引号台词、动作提示、普通动作句。
3. 超长动作按句末标点继续切分；单镜目标上限 90 字符，单元上限 140 字符。
4. 将相邻单元组合到不超过上限，生成一个镜头；记录组合首尾的真实字符偏移，`quote = scriptText.slice(start, end)`。
5. 标题使用 `场号｜动作前 20 字`，超长加省略号，避免生成半截无提示的标题。
6. 字段由原文启发式推导：主体取动作句主语或对白说话人；景别、运镜、光线、风格、时长按关键词与原文长度选池；对白 / 舞台提示进 notes。

同一输入、同一 `now` 下重复调用产生相同文本、偏移与字段（ID 与时间可不同）。这保证重拆预览和测试可复现。

局限：启发式不是语义理解，复杂嵌套场景、多人同时说话、非标准剧本格式可能拆得不理想；用户可编辑或调整原文后重拆。

## 5. 编辑、revision、锁与重抽

- `updateShot(project, shotId, patch, { expectedRevision })`
  - 未传 `expectedRevision` 直接拒绝；
  - 不一致返回 `revision-conflict`，附当前镜头、字段差异、表单值；
  - 成功则 revision +1、追加 history、`status = edited`、更新 `updatedAt`。
- 冲突是乐观并发控制：页面拒绝覆盖并展示当前值 / 表单值；用户可重新加载或明确「以最新 revision 覆盖」。
- `rerollShot` 只重抽未锁定字段；默认 variant 取 `history.length`，通过字段候选池产生不同组合。`changedFields` 用于提示变化项；全部字段锁定或生成值无变化时返回明确错误。
- 重抽只影响目标镜头；其他镜头与其 revision 不变。
- `lockedFields` 同时影响重抽与整本重拆的匹配保留。

## 6. 整本重拆

`previewResplit`：

- 用最新 `scriptText` 重新拆镜；
- 对旧镜头与新草稿做内容优先的一对一匹配：先配对所有原文精确项，再配对相似度不低于 0.72 的高度相似项；数字区间只用于同一文本的消歧，不能单独构成匹配；
- 重复文本按 source 区间距离、再按旧镜头 / 新草稿出现顺序稳定消歧；
- 输出 `keep / add / remove` 项、计数（含 `removedAttempts / removedReviews`）、是否需确认与稳定预览 token；
- 标记保留项是否更换了原文位置、移除项是否含用户编辑、每项将连带删除的样例 / 盲评数量；
- token 覆盖 `scriptText`、rules、镜头 id / revision / source / 字段 / 锁定 / 引用、attempts 与 reviews 的引用关系。

`applyResplit`：

- 必须携带 `expectedPreviewToken`；未携带返回 `missing-preview-token`，与当前项目不匹配返回 `stale-preview` 并附最新预览，均不写入；
- token 校验通过后，有移除且未传 `confirmRemove` 时返回 `needs-confirmation`；
- 匹配项保留 id、字段、锁定、checks、历史、参考引用，仅更新 source / sceneLabel；source 变化才 revision +1 + history；
- 新增项使用新 ID；移除项从目标清单中过滤，必要时提升 rules revision；
- 移除镜头时同时删除其 attempts，并删除这些 attempts 对应的 reviews；
- 结果再次经过 `normalizeProject` 校验，返回已规范化项目；预览与应用复用同一构建逻辑，并以 token 确认输入一致，避免应用时静默重算出不同结构；
- 页面在预览 / 应用前冲刷剧本 debounce，持有当前 token；项目或剧本变化会清除待应用预览并提示重新预览；应用期间禁用按钮防止重入。

## 7. Packet 编译与参考资产

- `prompt` 只拼装中文单镜画面内容：主体、动作、场景、景别、运镜、光线、风格、备注；空槽位省略，不写占位符。必填字段为空仍产生 warnings。
- 时长、画幅与 profile 版本不写入 `prompt`，保留在 `parameters`（`durationSec / aspectRatio / profileVersion`）；页面在复制 prompt 前显示 `5s · 16:9 · manual-text v1` 形式的参数摘要。
- `negativePrompt` 独立于 `prompt`。为空时 warning 为条件式文案：支持负向提示的模型可补充，不支持时（如 Runway Gen-4）可忽略。
- `referenceIds` 只保留当前项目 assets 中真实存在、且在本镜勾选的资产；缺失的引用会从 packet 中剔除并产生 warning。
- 时长限制 2–15 秒，画幅限定 16:9 / 9:16 / 1:1 / 4:3；这些是通用 profile 边界，不保证每个具体模型都支持，选用时需按模型能力调整。
- `packetToJson` 带缩进与末尾换行；文件名含镜头 ID 与 revision，可复制或下载。
- 页面显示 packet 基于已保存 revision；表单未保存的修改不进入 packet。

## 8. 样片、盲评与指标

### 登记

- AB 默认 take 由同镜同组最大 take + 1 得出；可手填，但重复会被拒绝。
- A 组 source 读取整本剧本；B 组 source 读取 packet prompt，并保存 packetSnapshot。
- 历史候选使用 `attemptMode = historical`，无 arm/take，必须提供中性 `candidateLabel`；它可与 AB 同镜共存，但不参与 take 编号。
- 无样片也可登记，`sample.kind = none` 表示只做输入对照。

### 盲评

- `buildBlindQueue` 只包含未评审 attempt；用种子洗牌；返回项只含 `blindId / attemptId / shotId / shotTitle / sampleKind / checks`，不含 arm、take、candidateLabel、provenance、样片值或 packet。
- 盲评卡片只显示中性样片状态（「无样片（仅输入对照）」「URL 样片已登记」「本地授权样片经不透明媒体路由读取」）；URL 在盲评期不写入可见文本、`href` 或按钮，无法直接打开；文件样片使用 `<video>` 指向 `/api/media/:attemptId`。
- 页面批次进行时临时隐藏样片登记表、统计与揭晓区，避免从其他区域反推组别；提交最后一条后恢复。
- 提交校验：attempt 存在、未被评审、items 与该 attempt 的冻结 `packetSnapshot.checks`（优先）或当前镜头 checks 完全一致；`overall = items.every(pass)`。冻结 checks 与当前镜头 checks 不一致时，仍按登记时的快照校验与保存，避免盲评结果因镜头后续编辑而丢失。
- 盲评提交先得到新的内存项目，再等待服务端 `PUT` 成功；成功后提示“已保存”并推进。保存失败时恢复提交前的内存项目、保留当前卡片并允许重试，绝不提前提示“已记录”。
- 「稍后继续」丢弃未提交填写；下次重新洗牌。所有盲评结果仍保留 blindId，便于导出审计。

### 指标

对每个组别（A / B）与目标镜头集合：

```text
首抽 = 该镜该组 take == 1 的 attempt
首抽命中 = 存在该 attempt，且已提交 review，且 review.overall == hit
首抽分母 = 该组别中实际登记了 take 1 的目标镜头数
首抽命中率 = 首抽命中的目标镜头数 / 首抽分母
```

- 没有 take 1 的目标镜头计入 `noAttempt`，不进入分母；未盲评仍进入分母，并单独报告 `unreviewed`。
- 因此 `attempted === total`，`reviewed` 是 `total` 的子集；`targets.total` 始终是完整目标清单长度。
- 另报告：
  - 全部尝试命中数 = 该组所有已评 attempt 中 hit 数；
  - 至少一次命中的镜头数 = 该组在目标镜头中至少有一条 hit attempt 的镜头数。
- `byArm` 与 `combined` 只统计 `attemptMode = "ab"`；`historical` attempt 的 arm/take 为空，不进入任何 AB 首抽或合并分母。
- 单独输出 `historical: { candidates, reviewed, hits, misses, unreviewed }`；页面标注“历史候选（不计首抽）”，并显示固定说明 `historicalNote`。
- `computeMetrics` 在页面使用；`scripts/score.mjs` 独立实现同一口径，用于交叉核对；JSONL meta / review 行与评分 bundle 都保留 `attemptMode / candidateLabel / provenance / arm / take`。
- 小样本提示固定输出，不进行显著性推断。

## 9. 存储、导入与导出

- 项目正文只经本地 API 读写，服务端以 `.data/projects/<id>.json` 为唯一权威；默认目录可用 `FRAMEFORGE_DATA_DIR` 覆盖。每次写入使用临时文件 + `rename`，每个项目串行写入。
- 本地文件样片由 `backend/main.mjs` 的 `GET|HEAD /api/media/:attemptId` 提供：按 attempt id 查项目，`sample.value` 相对 `FRAMEFORGE_MEDIA_ROOT` 解析，realpath 校验根目录包含关系，只服务已知媒体扩展名；支持单段 Range、206、416、HEAD，流式读取。未配置根目录返回 503，越界 / 缺失 / 文本文件返回 404，路由不显示文件名、组别或 take。
- 页面启动先请求 API 项目列表，取最近项目或由 API 创建空白项目；API 不可用时显式显示“API 未连接”，不回退 localStorage。
- localStorage 只保存 `frameforge.lastProjectId`；旧 key `frameforge.project.v1` 只用于“迁移本机旧项目”读取，导入成功后才删除。
- 页面写操作通过串行保存队列发送：专用接口用于初始拆镜、单镜保存、重抽，其余写操作走 `PUT /api/projects/:id`。每次写入携带服务端项目 revision；409 时拒绝覆盖并提示重新加载。
- 已有镜头时，剧本输入是仅本页内存中的草稿；必须执行“重新预览 → 应用重拆”，新的剧本与镜头结构才一起写入 API。其他写操作不会把未应用草稿写入服务端。
- 项目导入：页面先本地 `parseProjectJson` 提示用户，再调用 `POST /api/projects/import`；API 重新执行归一化与 M1 严格校验。id 冲突默认分配新项目 id，不覆盖现有项目。
- 导入校验拒绝：`source.quote` 与 `scriptText.slice(start, end)` 不一致；`referenceIds` 指向不存在的资产；review 的 items 与 attempt 所属镜头的 checks 不完整、重复或含额外 check；显式 `overall` 与 `items.every(pass)` 的推导值不一致。错误路径定位到具体镜头 / review / item。
- 已有盲评的镜头禁止修改 checks（`checks-locked-by-review`），避免生成无法重新导入的历史数据；其他字段仍可编辑。
- 项目导出：页面内存中的完整 JSON；`serializeProject` 末尾换行。导出不依赖服务端专用下载接口。
- 评分数据包：`buildScoreBundle` 内含项目元信息、目标镜头、镜头 checks、attempts、reviews；不包含 packetSnapshot 大文本与 scriptText。
- 盲评 JSONL：首行是 `frameforge-score-meta`，含 `schemaVersion / projectId / projectName / rulesRevision / targetShotIds / shots / attempts / exportedAt`；随后每行一条 `frameforge-review`，保留 arm / take 供揭晓审计。独立脚本按 meta 的完整目标与 attempts 复算，分母与页面一致。
- 旧格式 JSONL（无 meta）仍可解析，但只能按已出现过的 shotId 推断目标与 attempts；CLI 的 `sourceKind` 会明确标注「不等同页面完整分母」。
- 多标签页：不再监听 localStorage 项目正文；同一项目的并发写入由服务端 revision 拦截，后写方收到 409 并提示重新加载。

## 10. Web 层

- 无框架，单模块 `frontend/web/app.js`；集中 `state`，`renderAll` + 局部 render。
- 三块视图：
  1. 剧本与拆镜：原文、样例、整本拆镜、重拆预览、镜头摘要。
  2. 镜头工作台：搜索、列表、字段表单、锁、checks、资产、历史、冲突框、重抽、packet。
  3. 样片与盲评：默认简化视图为“一镜一题、符合 / 不符合一键保存”；完整登记、attempt 表、盲评批次、揭晓、统计、目标清单与导出收在默认折叠的「高级：登记样片与 A/B 实验」中，旧 A/B / 多 check 项目仍直接显示完整界面。
- 所有用户内容经 `esc()` 转义；外部样片 URL 仅允许 `http/https`，用 `noopener noreferrer` 打开；盲评期 URL 不写入可见文本或 `href`。
- 状态提示：顶部显示本地 API 地址、服务端 revision、保存 / 保存冲突 / API 未连接状态；另用 toast 提示冲突、校验与 packet 警告。
- 事件使用 `data-action` 委托；表单提交阻止默认行为并调用核心库或 API。
- 页面唯一的网络入口是 `frontend/web/api.js`；所有项目读写都经本地 API。复制使用 Clipboard API 或兜底 `execCommand`；下载使用 Blob URL。
- API 未连接时提供“重试连接”；旧 localStorage 项目通过“迁移本机旧项目”显式导入。

## 11. 测试

- `npm test`（unit + integration + regression）66 项，覆盖：
  - 拆镜：空输入、场标题、偏移一致性、重复文本、长动作、对白主体、确定性；
  - 编辑：revision / history、冲突差异、锁保留、单镜隔离、全锁错误、重拆预览与确认、盲评后 checks 锁定；
  - packet：完整性、资产过滤、警告、rulesRevision；
  - 样片与盲评：B 快照、take 递增、盲评洗牌 / 隐藏、队列不泄露 URL / 文件名 / take / 组别、hit / duplicate、手工指标、导出；
  - 历史候选：旧 AB 兼容、历史登记约束、队列隐私、historical 桶不进 AB 分母、bundle / JSONL / CLI 一致；
  - 简化演示种子：段 4 镜头只有唯一问题「叶公抬头看雕龙，这一镜是近景吗？」，`pass=true/false` 分别归一化为 hit / miss 且可再次载入；
  - 盲评保存：镜头 checks 事后变更时按 attempt 冻结快照提交仍可保存；无快照的旧 attempt 回退当前 checks；
  - 媒体路由：临时素材根与自写假字节，200 / 206 三种 Range / 416 / HEAD / CORS、缺失 / 越界 / 文本文件 404、未配置 503；
  - 导入校验：往返、非法 JSON / schema、重复 ID / 未知引用、五类非法 review / source / reference 形态、错误路径；
  - 独立脚本：手工期望、bundle、meta JSONL、旧格式 JSONL、项目 JSON 四路口径一致性、JSONL 引用与坏行报错；
  - 公开夹具链路：从 `test/fixtures/review-flow.json` 登记 A/B attempts，校验 take 递增与重复拒绝、盲评队列隐私，完成盲评后导出 bundle / JSONL，并用独立 `score.mjs` 复算分母、命中、noAttempt 与 unreviewed；
  - 浏览器准备：`findChromePath` 可注入候选；候选为空时抛出包含 `test:e2e:prepare` 与 `CHROME_PATH` 的明确错误，测试不依赖本机 Chrome；
  - harness：样例项目可导入、冻结目标 / checks 一致、预算 0 与登记顺序完整、评分示例期望值、模板 meta 行；
  - API / 存储：临时目录与随机端口上的健康检查、创建、拆镜、镜头编辑 / 锁定、GET / 列表一致、关闭重启恢复、项目与镜头 revision 冲突、导入 id 冲突、评分一致、错误码 / 405 / 非法 JSON / CORS；
  - 静态边界：`/src/web/`、`/shared/` 映射与 `/src/lib/` 旧路径兼容；拒绝 `.data`、`backend`、`test`、`harness`、`.git`、`package.json` 与 `/api`。
- `npm run test:e2e` 6 项，使用系统 Chrome/Chromium + CDP（不引入 Playwright/Puppeteer）：
  - 载入样例 → 拆镜 → 锁定 subject、设置 framing 近景 → 保存 → 刷新后断言锁与景别保留；
  - 双标签：A 保存后 B 用旧 revision 保存，出现明确冲突状态，服务端保留 A 的值且版本不推进；
  - 页面已加载后关闭 API，保存显示“API 未连接”；同一端口/数据目录恢复后点击重试成功写入；
  - 简化历史候选：运行时用 canvas + MediaRecorder 生成真实可解码 WebM，经不透明媒体路由播放并断言时间推进、暂停与画面尺寸；默认只有一个问题与两个按钮，判定前不泄露标签 / 来源 / 文件名；点击后服务端成功才显示「已记录」与来源；第二条、揭晓、刷新恢复与 historical 统计一并校验；
  - 无片 / 本地视频 / 保存失败：无片时按钮禁用；选择本地视频后临时播放且不显示文件名；注入 PUT 500 后不显示「已记录」、不前进、保留视频与选择；重试成功写入；
  - 旧多 check 项目：不含简化条件时仍显示完整评审界面，可进入盲评并逐项提交，服务端记录 4 项 checks。
- 无预装 Chrome 时可用 `npm run test:e2e:prepare` 复用本机浏览器，或用固定版本 `@puppeteer/browsers@3.3.0` 下载 Chrome for Testing 到 `.cache/chrome/`（不提交）；`CHROME_PATH` 始终优先。
- E2E 失败时把截图、DOM、页面日志写入 `test-results/`；CI 校验 `CHROME_PATH` 存在且可执行、保存完整 E2E 日志，并显式断言 tests 6 / pass 6 / fail 0，失败时上传证据。

## 12. 关键取舍

| 取舍 | 原因 |
| --- | --- |
| 零依赖 + 原生 ESM | 启动简单、可审计；避免供应链与构建复杂度 |
| 前后端分进程 | 浏览器只经真实 HTTP API 读写；服务端权威校验与文件持久化，刷新 / 重启可恢复 |
| 静态服务器只服务 `frontend/web/` 与 `shared/` | 把页面入口与数据 / 服务端 / 测试文件隔离，避免误暴露 |
| 共享核心库 | 页面、API、测试、评分工具使用同一数据契约，减少口径漂移 |
| 确定性启发式拆镜 | 可复现、可预览、无模型成本；不追求语义完美 |
| 显式 revision + 冲突 | 多标签页 / 重启 / 导入后不静默覆盖用户编辑 |
| 文件存储 + 原子 rename | 本地演示无需数据库；单项目串行写入可恢复、可审计 |
| 重拆先预览 | 保留编辑与锁定，移除必须确认 |
| 剧本草稿仅内存 | 已有镜头时直接改原文会破坏 source 偏移；必须与重拆结果一起写入 |
| 盲评隐藏整页相关区域 | 仅隐藏卡片组别不足以防推断；批次隔离更可靠 |
| 独立评分脚本 | 规避页面评分自证；交叉实现便于发现公式错误 |
| 不接视频 API | 不产生费用、不引入密钥；样片由用户外部获得或留空 |

## 13. 已知限制

- 拆镜基于规则，无法理解复杂指代、多人同场交错对白、非常规排版。
- 盲评由人工完成；没有自动视频理解或质量打分。
- 没有统计显著性检验；小样本只描述。
- 本地演示无鉴权，只绑定 `127.0.0.1`；不适合直接暴露到公网。
- 单进程文件锁只覆盖当前 API 进程；同一 `.data` 目录不应同时被多个 API 进程写入。
- 文件写入使用 rename 原子替换，但未实现 fsync；极端断电场景仍可能丢失最后一次成功响应前的写入。
- 已有镜头时，未应用的剧本修改只在本页内存中，刷新会丢失；页面会明确提示并通过重拆流程写入。
- 真实浏览器 E2E 依赖本机 Chrome / Chromium，由 `npm run test:e2e` 单独运行，不计入无浏览器的 `npm test`；找不到浏览器时明确报错，可用 `npm run test:e2e:prepare` 下载到 `.cache/chrome/`。
- 不包含真实付费跑批，因此仓库内没有可公开分发的真实视频样片；本地授权素材通过 `FRAMEFORGE_MEDIA_ROOT` 接入，其他场景可用 `sample.kind = none` 完成输入侧对照与流程验收。
- 媒体路由是本机演示能力，无鉴权；只应把根目录指向已授权素材，不应指向用户主目录或其他敏感目录。浏览器实际能否解码取决于本地视频编码与浏览器支持（H.264/AAC 的 MP4 兼容性最好）。
