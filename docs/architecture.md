# 帧序工坊 · 前后端分离架构

本文记录当前纵切的进程边界、权威数据、失败策略与本地安全边界。接口细节见 `docs/api-contract.md`。

## 1. 两个进程

```text
浏览器
  http://127.0.0.1:4173/src/web/
        │  /src/web/ → frontend/web/；/shared/ → shared/
        │  fetch(JSON)，仅访问 http://127.0.0.1:8787/api
        ▼
backend/main.mjs  (API，默认 127.0.0.1:8787)
  ├─ 导入 shared/model.js / split.js / editing.js / review.js
  ├─ 校验、命令执行、revision、评分均以服务端结果为准
  ├─ backend/store.mjs
  │     └─ .data/projects/<encodeURIComponent(project-id)>.json
  └─ GET|HEAD /api/media/:attemptId
        └─ 只读 FRAMEFORGE_MEDIA_ROOT 内的已登记媒体（Range / 206）

frontend/serve.mjs  (静态前端，默认 127.0.0.1:4173)
  └─ 只读 frontend/web/ 与 shared/ 白名单；/src/lib/ 仅作旧路径兼容；
     不代理 /api，不读取 .data、backend、test、harness
```

- `npm run api`：启动 `backend/main.mjs`。
- `npm run web`（或 `npm start`）：启动 `frontend/serve.mjs`；`scripts/serve.mjs` 是同一入口的薄兼容层。
- `npm run dev`：零依赖双进程启动器；任一子进程退出时停止另一个。

两个进程可独立启动、独立停止。浏览器入口只由静态服务器提供；项目读写只由 API 提供。

## 2. 权威与共享层

`shared/*.js` 仍是纯 ESM 领域层，无 DOM、无 Node API、无网络：

| 模块 | API 侧用途 |
| --- | --- |
| `model.js` | 项目归一化、严格导入校验、JSON 契约 |
| `split.js` | 初始拆镜；确定性、可复现 |
| `editing.js` | 单镜保存、锁、重抽、整本重拆、目标、资产、删除样例 |
| `review.js` | 样片登记、盲评、指标、评分包与 JSONL |
| `packet.js` | 模型输入 packet 编译 |
| `ids.js` | ID 与时间 |

页面仍复用同一套领域函数做本地表单校验、重拆预览、盲评队列、packet 预览与导出，但**服务端会重新校验并以其结果为准**。页面不能仅凭本地归一化结果写入文件。

## 3. 文件持久化

- 默认目录：`.data/projects/`；`FRAMEFORGE_DATA_DIR` 可覆盖。
- 一个项目一个文件：`<encodeURIComponent(project-id)>.json`。
- 文件外层：

  ```json
  {
    "kind": "frameforge-project-file",
    "schemaVersion": 1,
    "revision": 4,
    "savedAt": "2026-12-02T08:40:47.000Z",
    "project": { "...": "完整 Project" }
  }
  ```

- 写入流程：同目录唯一临时文件（`wx`）→ `rename` 覆盖目标；失败时删除临时文件。
- 每个项目在进程内有串行写队列；读-改-写在队列内完成，`expectedRevision` 不匹配时绝不写入。
- 启动时扫描目录，读取并重新归一化项目；损坏文件跳过并打印警告，不影响其他项目。
- `.data/` 已加入 `.gitignore`，不进入提交。

## 3.1 本地媒体读取

- `FRAMEFORGE_MEDIA_ROOT` 是唯一允许读取的素材根目录；未配置时 `GET|HEAD /api/media/:attemptId` 返回 503。
- 路由只接受不透明 attempt id，在 `ProjectStore` 中反查 attempt；只有 `sample.kind = file` 可读。
- `sample.value` 按相对路径解析，拒绝绝对路径、盘符、UNC、空段、`.`、`..` 与 NUL；解析后对根目录与目标都做 `realpath` 并检查包含关系，防止 symlink 逃逸。
- 只服务已知媒体扩展名；文本正文等未知扩展名返回 404，避免素材根目录中的剧本 / 提示词被当作二进制流读取。
- 支持单段 Range（`start-end`、`start-`、`-suffix`）、`206`、`416`、`HEAD`、`Accept-Ranges` 与 `Content-Range`；文件通过 `createReadStream` 流式读取，不整文件载入内存。
- 响应不包含项目名、arm、take 或文件名。

## 4. 并发与 revision

有两层 revision：

1. **服务端项目 revision**（文件外层）：每次成功写入 +1。项目列表、GET、写入响应都会返回。
2. **项目内 rules / shot revision**：沿用既有领域层的编辑语义。

写入约束：

- `PATCH /api/projects/:id`、`PUT /api/projects/:id`、`POST .../split`、`PATCH .../shots/:shotId`、`POST .../shots/:shotId/reroll` 都要求 `expectedRevision`。
- 单镜 PATCH / reroll 还要求 `expectedShotRevision`，同时校验项目与镜头。
- 不匹配返回 HTTP 409 `revision_conflict`，带 `currentRevision` 与冲突细节；文件不变。
- `POST /api/projects/import` 是显式导入通道：id 冲突默认分配新项目 id；`replace: true` 才覆盖同 id 项目。

## 5. 浏览器保存队列

`frontend/web/app.js` 中所有写操作进入单一串行队列：

1. 每次写操作排队执行，避免旧响应晚到覆盖新状态。
2. `PUT /api/projects/:id` 使用当前服务端 revision；成功后更新页面保存的 revision。
3. 初始拆镜、单镜保存、重抽使用专用接口；其他结构写操作（名称、目标、资产、样片、盲评等）走 PUT。
4. 409 冲突不覆盖：进入“保存冲突”状态，提示重新加载；重新加载前阻止继续写入。
5. 网络失败显式显示“API 未连接”，不静默回退到 localStorage。

### 剧本草稿

已有镜头时，直接改剧本会让现有 `source.start/end` 与 `source.quote` 失效，因此：

- 页面把这段文字视为**仅本页内存中的草稿**，不写 localStorage；
- 其他项目修改仍可经 API 保存，序列化时会剔除未应用的重拆草稿；
- 只有执行“重新拆镜（先预览）→ 应用重拆”后，新的剧本与镜头结构才一起 PUT 到服务端；
- 刷新页面会丢弃未应用的剧本草稿，页面顶部会明确提示。

## 6. 本机安全边界

- API 与静态服务器只绑定 `127.0.0.1`。
- 本地演示无鉴权，不假设多用户。
- CORS 默认只允许 `http://127.0.0.1:4173` 与 `http://localhost:4173`；可用 `FRAMEFORGE_CORS_ORIGINS` 逗号分隔扩展。允许列表外的 Origin 返回 403。
- 静态服务器仅允许 `frontend/web/` 与 `shared/` 下的规范化路径，并保留 `/src/lib/` 旧路径映射；拒绝 `.data`、`backend`、`test`、`harness`、`.git`、`package.json` 与 `/api/*`。
- 不调用付费视频、转写或托管 API；样片仍由用户自行登记引用，不上传、不下载。`file` 样片只在本机盲评播放时经不透明媒体路由从 `FRAMEFORGE_MEDIA_ROOT` 读取，且仅限已登记 attempt 与已知媒体扩展名。

## 7. 旧数据迁移

- 旧版单页存储 key：`frameforge.project.v1`。
- 新页面启动只读该 key 判断是否存在旧项目，并显示“迁移本机旧项目”入口。
- 迁移调用 `POST /api/projects/import`；成功后才删除旧 key。
- 失败时保留旧 key，并展示 API 错误。
- 新页面正常运行只写入 `frameforge.lastProjectId`，不写项目正文。

## 8. 失败与恢复

| 场景 | 行为 |
| --- | --- |
| API 未启动 | 页面显式显示“API 未连接”，提供重试连接；不创建本地项目，不回退 localStorage |
| API 运行中断 | 保存失败并标红状态，保留待重试写入；恢复 API 后“重试连接”先探测 health，再重放上次失败保存，成功后才显示已保存 |
| 项目 revision 冲突 | 拒绝覆盖，提示重新加载；页面进入阻塞保存状态 |
| 镜头 revision 冲突 | 展示冲突框，可重新加载镜头或明确按最新 revision 覆盖 |
| 文件损坏 | 启动时跳过该文件并警告；其他项目正常加载 |
| 进程重启 | 从 `.data/` 文件恢复项目与 revision；浏览器 GET 后恢复页面 |
| 导入 id 冲突 | 默认分配新 id；不覆盖现有项目 |

## 9. 验收路径

```bash
npm run api   # 终端 A
npm run web   # 终端 B
```

1. 浏览器打开 `http://127.0.0.1:4173/src/web/`。
2. 首次启动由页面经 API 创建空白项目。
3. 粘贴剧本，点“整本拆镜”（`POST /projects/:id/split`）。
4. 在镜头工作台修改字段、锁定字段并保存（`PATCH /projects/:id/shots/:shotId`）。
5. 停止 API 再启动，保持同一数据目录。
6. 刷新页面，GET 恢复镜头、字段、锁定与 revision。

## 10. 测试分组与 CI

| 命令 | 目录 | 浏览器 | 内容 |
| --- | --- | --- | --- |
| `npm run test:unit` | `test/unit/` | 否 | 拆镜、编辑、重抽、packet、盲评、历史候选、harness、导入校验 |
| `npm run test:integration` | `test/integration/` | 否 | API 契约与持久化、静态白名单、`/src/web/`、`/shared/`、旧 `/src/lib/`、根路径 302、媒体 Range |
| `npm run test:regression` | `test/regression/` | 否 | 项目 JSON 往返、重拆、盲评稳定保存、独立评分脚本 |
| `npm test` | 上述三组 | 否 | unit + integration + regression |
| `npm run test:e2e` | `test/e2e/` | 是 | 系统 Chrome/Chromium + CDP：持久化、双标签冲突、API 离线与重试、简化历史候选项一键判定、无片 / 本地视频 / 失败重试、旧多 check 兼容 |

- E2E 不依赖 Playwright/Puppeteer；用临时端口、临时数据目录启动 `backend/main.mjs` 与 `frontend/serve.mjs`，通过 `Page.addScriptToEvaluateOnNewDocument` 注入 `FRAMEFORGE_API_BASE`。
- 无预装浏览器时用 `npm run test:e2e:prepare`：默认复用 `CHROME_PATH` / 系统 Chrome，否则用固定版本 `@puppeteer/browsers@3.3.0` 下载 Chrome for Testing 到 `.cache/chrome/`（已忽略，不提交），stdout 输出可直接导出的路径。
- 失败时把截图、DOM 与页面日志写到 `test-results/`（已忽略，不提交）；CI 在失败时上传 `test-results/` 与服务日志。
- `.github/workflows/ci.yml` 在 Ubuntu 上安装 Node 22 与 Chrome，先校验 `CHROME_PATH` 存在且可执行并打印版本；用 `RUNNER_TEMP` 数据目录启动 API/静态服务并轮询 `/api/health` 与 `/src/web/`，依次运行四组测试，保存 E2E 完整日志并断言 tests 6 / pass 6 / fail 0，`always()` 清理后台进程。

本轮实际验证命令与结果见 `docs/qoder-development-log.md`。
