# 帧序工坊 FrameForge

把剧本拆成可独立投喂视频模型的镜头；每个镜头可编辑、锁字段、单独重抽；用本地授权素材的盲评比较「A 原剧本直投」与「B 拆镜输入」的首抽命中率。仓库不包含任何媒体正文，真实素材只通过本机 `FRAMEFORGE_MEDIA_ROOT` 读取。

这是 Qoder 比赛版：零 npm 依赖、原生 HTML/CSS/ESM。当前为本地前后端分离纵切：静态前端 + 权威 API + 文件持久化，页面、API、测试与评分脚本共用同一套数据契约。

## 快速开始

应用运行要求 Node.js >= 20，无需安装运行依赖。真实浏览器 E2E 使用 Node 内置 `WebSocket`（Node 22+）与本机 Chrome / Chromium，可用 `CHROME_PATH` 指向浏览器可执行文件。

### 干净环境运行真实浏览器 E2E

无预装 Chrome 时，用下面的准备命令下载 Chrome for Testing 并导出路径；已安装 Chrome 时直接复用，不重复下载。浏览器只写入 `.cache/chrome/`，该目录与运行时依赖都不会提交。

```bash
export CHROME_PATH="$(npm run --silent test:e2e:prepare)"
npm run test:e2e
```

PowerShell：

```powershell
$env:CHROME_PATH = (npm run --silent test:e2e:prepare)
npm run test:e2e
```

准备脚本默认优先 `CHROME_PATH` 与系统浏览器；找不到时才用固定版本 `@puppeteer/browsers@3.3.0` 通过 `npx` 下载。需要单独验证下载路径时可运行 `node test/e2e/prepare-chrome.mjs --download`。

### 一个命令启动两个进程

```bash
npm run dev
```

- 页面：`http://127.0.0.1:4173/src/web/`
- API：`http://127.0.0.1:8787/api`
- 数据目录默认 `.data/projects/`，首次运行自动创建。
- `Ctrl+C` 同时停止两个进程。

### 或分别启动

```bash
npm run api   # 终端 A：本地 API
npm run web   # 终端 B：静态前端（npm start 等价）
```

首次使用：

1. 页面启动后经 API 创建或载入最近项目；
2. 在「剧本与拆镜」粘贴剧本，或点「载入样例剧本」；
3. 点「整本拆镜」；
4. 进入「镜头工作台」检查字段、锁定需要固定的项、保存或重抽；
5. 到「样片与盲评」登记 A/B 样片，开始盲评；
6. 在统计区导出评分数据，用独立脚本复算。

历史候选项目默认使用简化视图：一次一条候选、一个问题、「符合 / 不符合」点击即保存；保存成功后才显示来源，旧 A/B 与多 check 项目仍保留完整评审界面。

已有本机旧版 localStorage 项目时，页面顶部会显示「迁移本机旧项目」。迁移成功后才删除旧 key；失败时旧数据保留。

### 真实案例与无素材兜底

```bash
export FRAMEFORGE_MEDIA_ROOT="<本地授权素材根目录>"
npm run seed:real       # 叶公好龙·段4：2 条历史候选，可播放 / 盲评 / 揭晓 / 恢复
npm run seed:demo       # 公开合成夹具：无真实媒体，只验证流程与评分
```

两个种子都通过共享规范化与 `ProjectStore` 写入本机 `.data/projects/`，默认不覆盖已有项目；重建时附加 `-- --replace`。真实路径的视频只在判定时经不透明 `/api/media/:attemptId` 读取，页面不显示文件名、组别或 take。真实种子固定一镜一题：「叶公抬头看雕龙，这一镜是近景吗？」，用「符合 / 不符合」一键记录，保存成功后才揭晓来源。完整两分钟演示、预期画面与失败排查见 [`docs/demo.md`](docs/demo.md)。

## 进程与边界

```text
浏览器 127.0.0.1:4173
    │ /src/web/ → frontend/web/
    │ /shared/  → shared/
    ▼
frontend/serve.mjs（静态前端，零依赖）
    │ fetch JSON
    ▼
backend/main.mjs（API 127.0.0.1:8787）
    ├── shared/*   纯领域层（无 DOM、无 Node API）
    └── .data/projects/<id>.json
```

- 浏览器只通过真实 HTTP API 读写项目；项目正文不写 localStorage。
- 静态服务器只提供 `frontend/web/` 与 `shared/` 白名单；`/src/lib/` 保留旧路径兼容；不代理 `/api`，不提供 `.data`、`backend`、`test`、`harness`、`.git`。
- `scripts/serve.mjs` 是静态服务器的薄兼容入口，`node scripts/serve.mjs` 仍可直接启动。
- API 是校验、命令执行、revision 与评分口径的权威；页面只做预览与交互。
- 本地演示无鉴权，只绑定 `127.0.0.1`；CORS 默认仅允许 `127.0.0.1:4173` 与 `localhost:4173`。

## 能力

- **确定性拆镜**：识别场标题、段落、对白、动作与句末标点；重复文本用字符偏移消歧；结果可复现。
- **单镜编辑**：11 个结构化字段、每镜自定义验收 checks、参考资产关联、版本历史。
- **锁字段与重抽**：重抽只动未锁定字段，其他镜头不受影响；服务端在同一事务中先应用表单再重抽。
- **整本重拆**：先显示保留 / 新增 / 移除预览；移除需确认；匹配镜头保留编辑与锁定；应用后整项目 PUT 到 API。
- **模型输入 packet**：`manual-text` profile 组装 prompt、负向提示、参数与 checks；可复制 / 下载；只纳入本镜勾选的参考资产。
- **本地授权素材盲评**：A = 整本剧本，B = 镜头 packet；登记时冻结输入快照；盲评打乱顺序、隐藏组别，并临时隐藏可能泄露组别的区域。历史候选使用中性标签、无 `arm/take`，只记录盲评与揭晓，不进入首抽统计。
- **一镜一题简化判定**：历史候选且镜头仅一个 check 时，默认一次只显示一条候选、一个问题与「符合 / 不符合」；点击即保存，服务端成功后才显示「已记录」与来源，失败回滚并保留视频与选择。无片或播放失败时按钮禁用，可选本地视频做临时预览（object URL，不上传、不写库）。
- **本地媒体播放**：`sample.kind = file` 通过 `FRAMEFORGE_MEDIA_ROOT` 与本机不透明媒体路由播放；支持 `Range` / `206` / `HEAD`，只读素材根目录内已登记的媒体文件，不上传或复制素材。
- **验收统计**：B / A 首抽命中率（原始 hits / 已登记首抽）、noAttempt / 未盲评、全部尝试命中、至少一次命中的镜头数；目标镜头可显式指定。
- **本地 API + 文件持久化**：项目级串行写、临时文件 + rename、启动恢复；保存使用服务端项目 revision 与镜头 revision，冲突拒绝覆盖。
- **本地优先**：不调用付费视频 API、不上传样片；仅在本机按项目引用读取 `FRAMEFORGE_MEDIA_ROOT` 内的授权媒体；项目 JSON 与评分导出由浏览器本地下载。

## 数据与 API

- 项目文件：`.data/projects/<encodeURIComponent(project-id)>.json`。
- 覆盖目录：`FRAMEFORGE_DATA_DIR=/path/to/data`。
- 本地授权素材根目录：`FRAMEFORGE_MEDIA_ROOT=/path/to/media`；未配置时真实文件样片返回 503，不影响无样片 / URL 流程。
- 覆盖 API 端口：`API_PORT=8787`。
- 覆盖静态端口：`PORT=4173`。
- 扩展 CORS：`FRAMEFORGE_CORS_ORIGINS=http://127.0.0.1:4174,http://localhost:4174`。
- 浏览器 API base 默认 `http://127.0.0.1:8787/api`，可在模块加载前设置 `globalThis.FRAMEFORGE_API_BASE`。

接口清单、错误码、CORS、导入与 revision 语义见 `docs/api-contract.md`；进程与失败策略见 `docs/architecture.md`。

## 验收路径

自动测试：

1. `npm test`：`test/unit/`、`test/integration/`、`test/regression/` 共 66 项测试。
2. `npm run test:e2e`：真实 Chrome 下 6 项端到端验收（保存后刷新持久化、双标签旧 revision 冲突、API 离线失败与恢复重试、简化历史候选一镜一题与一键保存、无片 / 本地视频 / 保存失败重试、旧多 check 项目高级盲评），截图写入 `test-results/`。

手工验收：

1. 启动 API 与页面，确认顶部显示本地 API 地址和服务端 revision。
2. 粘贴剧本 → 整本拆镜 → 修改并锁定字段 → 保存。
3. 停止 API、再启动同一数据目录，刷新页面；项目和锁定字段恢复。
4. 导入 `harness/sample-project.json`，按 `harness/experiment.freeze.json` 检查 3 个目标镜头。
5. 按 `harness/README.md` 登记 A/B、盲评、导出；或直接运行 `npm run seed:real` / `npm run seed:demo`，按 `docs/demo.md` 的两分钟路径验收历史候选与兜底夹具。
6. 用独立脚本复算：

   ```bash
   node scripts/score.mjs frameforge-score-<项目名>-<后缀>.json
   ```

7. 对照 `harness/scoring-example.md` 的期望值，确认公式口径。

详细实验协议见 `docs/harness.md`；本轮实际测试 / 浏览器验证 / 提交记录见 `docs/qoder-development-log.md`。

## 目录

```text
.
├── frontend/
│   ├── serve.mjs       零依赖静态服务器（/src/web/、/shared/、旧 /src/lib/）
│   └── web/            单页中文应用
│       ├── index.html
│       ├── styles.css
│       ├── app.js
│       ├── api.js      浏览器唯一 API 入口
│       └── favicon.svg
├── backend/
│   ├── main.mjs        本地 HTTP API（零依赖）
│   └── store.mjs       文件持久化与项目级串行写
├── shared/             共享核心（无 DOM、无外部依赖）
│   ├── model.js        数据契约、严格校验、JSON
│   ├── split.js        确定性拆镜与字段推导
│   ├── editing.js      保存 / 冲突 / 锁 / 重抽 / 重拆
│   ├── packet.js       manual-text packet
│   ├── review.js       样片、盲评、指标、导出
│   └── ids.js
├── scripts/
│   ├── serve.mjs       静态服务器薄兼容入口（node scripts/serve.mjs）
│   ├── dev.mjs         零依赖双进程启动器
│   ├── seed-real-case.mjs  本地授权素材历史候选种子
│   ├── seed-demo.mjs   公开合成夹具种子（无媒体）
│   └── score.mjs       独立评分脚本
├── test/
│   ├── fixtures.js
│   ├── fixtures/       公开盲评链路夹具（无媒体、无绝对路径）
│   ├── unit/           纯领域层与历史候选
│   ├── integration/    API、静态服务、URL 兼容与媒体 Range
│   ├── regression/     往返、重拆、盲评稳定保存、评分脚本
│   └── e2e/            真实 Chrome + CDP，无 Playwright
├── harness/            冻结实验、样例项目、模板、评分示例
├── docs/
│   ├── architecture.md
│   ├── api-contract.md
│   ├── demo.md
│   ├── design.md
│   ├── harness.md
│   ├── model-input-notes.md
│   └── qoder-development-log.md
├── .github/workflows/ci.yml
├── package.json
├── package-lock.json
└── README.md
```

## 命令

```bash
npm run dev                            # 同时启动 API + 静态前端
npm run api                            # 只启动 API
npm run web                            # 只启动静态前端
npm test                               # unit + integration + regression（无浏览器）
npm run test:unit                      # 纯领域层
npm run test:integration               # API、静态服务与 URL 兼容
npm run test:regression                # 往返、重拆、评分脚本
npm run test:e2e:prepare               # 无预装 Chrome 时准备并输出 CHROME_PATH
npm run test:e2e                       # 真实 Chrome；可用 CHROME_PATH 覆盖
npm run seed:real                      # 需 FRAMEFORGE_MEDIA_ROOT；写入段 4 历史候选
npm run seed:demo                      # 无媒体公开合成夹具
node scripts/score.mjs <文件>          # 独立评分，支持评分数据包 / 项目 JSON / JSONL
node scripts/score.mjs <文件> --json   # JSON 输出
```

`score.mjs` 刻意不 import 页面的评分实现，用独立代码复算同一公式。CI 在 `.github/workflows/ci.yml` 中先校验 `CHROME_PATH` 存在且可执行并打印版本，再依次运行四组测试；E2E 完整日志保存在 `RUNNER_TEMP/e2e.log`，并显式断言 6 个用例全部执行（tests 6 / pass 6 / fail 0）。失败时上传 `test-results/` 截图、DOM / 日志与服务日志。

## 数据与隐私

- 项目数据写入本机 `.data/projects/` 文件；浏览器 localStorage 只保存 `frameforge.lastProjectId`，旧版项目 key 只读用于迁移。
- 样片可留空、填 URL 引用或本地文件名引用；系统不上传、不下载；本地文件样片只在盲评播放或揭晓时经不透明 `/api/media/:attemptId` 从 `FRAMEFORGE_MEDIA_ROOT` 读取。
- 项目 JSON 与评分导出由浏览器本地下载。
- 无公网服务、无数据库、无鉴权、无外部字体或统计脚本。
- API 与静态服务器都只绑定 `127.0.0.1`。

## 真实案例状态（叶公好龙，本地授权素材）

| 项目 | 状态 |
| --- | --- |
| 本地授权原件 | 26 个 MP4、8 张 PNG、1 份 14 段剧本、2 份提示词、1 份 SRT；只在用户本机 |
| 公开仓库媒体 | 0；只保留 `harness/real-case/manifest.json` 的相对路径、字节数与 SHA-256 |
| 段 4 候选 | `04.mp4`、`4-1.mp4` 是同一镜头的 2 个 `historical-candidate`，不是 A/B，不是首抽 |
| 缺失生成记录 | 0 条可证明模型 / seed / 生成顺序 / 首抽的记录 |
| 待补配对 | 13 个段级文件名候选 + 段 4 两个候选仍待补证；`05-2` 不确定，6 个 `cgt-*` 未映射，4 个参考/样片未配对 |

口径：历史候选不进入首抽分母；目标镜头没有登记 take 1 attempts 时计入 `noAttempt`；不付费生成，不下载或外发本地素材。清单与核验说明见 `harness/real-case/`。

## 比赛边界

- 不调用付费视频生成 / 转写 / 托管 API，不做自动投递。
- 不复刻旧双工具启动包。
- 不把人工盲评包装成自动质量模型；统计输出带小样本提示。
- 零 npm 依赖；Node 只使用内置模块。

## 已知限制

- 拆镜是规则启发式，不是语义理解；复杂剧本需要人工调整。
- 盲评由人工完成，没有自动视频质量评分；不包含统计显著性检验。
- 已有镜头时，未应用的剧本修改只在本页内存中，刷新会丢失；需先预览并应用重拆才会写入 API。
- 本地演示无鉴权、无数据库；单进程文件锁不覆盖多个 API 进程同时写同一目录。
- E2E 需要本机 Chrome / Chromium（或 CI 安装），不计入无浏览器的 `npm test`；找不到浏览器时会明确报错而不是跳过。无预装浏览器可用 `npm run test:e2e:prepare` 准备，浏览器缓存在 `.cache/chrome/` 且不提交。
- 仓库内没有可公开分发的真实视频样片；本地授权素材只通过 `FRAMEFORGE_MEDIA_ROOT` 读取，其他场景可用 `sample.kind = none` 完成输入侧与流程验收。
- 一镜一题简化视图只用于「历史候选 + 镜头唯一 check」的项目；其他项目保持完整 A/B / 多 check 评审。无片时的本地视频只是当前页面 object URL 临时预览，不上传、不写库，刷新后需重选。

## 文档

- `docs/architecture.md`：双进程边界、持久化、保存队列、迁移与失败恢复。
- `docs/api-contract.md`：接口、错误码、CORS、媒体 Range、导入、revision 与事务语义。
- `docs/demo.md`：两分钟真实素材 / 无素材兜底演示、预期画面与失败排查。
- `docs/design.md`：架构、数据契约、拆镜 / 编辑 / 重拆 / packet / 盲评 / 历史候选 / 指标、取舍与限制。
- `docs/harness.md`：实验协议、评分口径、导出复算、异常处理。
- `docs/model-input-notes.md`：Runway / Kling / Veo / Sora 的输入差异、事实与推断、字段映射和待验证项。
- `harness/README.md`：harness 文件与本地步骤。
- `harness/scoring-example.md`：独立评分示例期望值。
- `docs/qoder-development-log.md`：Qoder 实际开发记录、测试输出与提交哈希。
