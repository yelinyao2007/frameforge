# 帧序工坊 · 本地 API 契约（v1）

- Base URL：`http://127.0.0.1:8787/api`
- 浏览器覆盖：`globalThis.FRAMEFORGE_API_BASE = 'http://127.0.0.1:8787/api'`
- 传输：`application/json; charset=utf-8`
- 请求体上限：20 MB
- 本机演示：无鉴权，只绑定 `127.0.0.1`

## 1. 通用约定

### 成功响应

项目类响应统一为：

```json
{
  "project": { "schemaVersion": 1, "id": "project-…", "…": "完整 Project" },
  "revision": 4
}
```

`revision` 是服务端项目版本（文件外层），不是 `project.rules.revision`，也不是单镜 `shot.revision`。

### 错误响应

```json
{
  "error": {
    "code": "revision_conflict",
    "message": "项目已被更新：……",
    "details": { "expectedRevision": 3, "actualRevision": 4 },
    "currentRevision": 4
  }
}
```

- `code`：稳定机器码。
- `message`：中文可读信息。
- `details`：可选；校验路径、冲突详情、重拆提示等。
- `currentRevision`：可选；仅版本冲突等场景提供。

错误码：

| code | HTTP | 含义 |
| --- | --- | --- |
| `bad_request` | 400 | 参数缺失、类型错误、请求体过大 |
| `invalid_json` | 400 | JSON 解析失败或顶层不是对象 |
| `validation_error` | 400 | 项目 / 字段 / review 校验失败 |
| `not_found` | 404 | 项目、镜头或 API 路径不存在 |
| `revision_conflict` | 409 | 项目或镜头 revision 不匹配；未写入 |
| `resplit-not-supported` | 409 | 已有镜头时调用初始拆镜接口 |
| `method_not_allowed` | 405 | 方法不允许；带 `Allow` 头 |
| `internal_error` | 500 | 未预期服务端错误 |
| `cors_not_allowed` | 403 | Origin 不在允许列表 |
| `media_root_unconfigured` | 503 | 未设置 `FRAMEFORGE_MEDIA_ROOT`，文件样片不可播放 |
| `media_root_unavailable` | 503 | 素材根目录不存在、不可读或不是目录 |

### CORS

- 默认允许：`http://127.0.0.1:4173`、`http://localhost:4173`。
- 扩展：`FRAMEFORGE_CORS_ORIGINS=http://127.0.0.1:4174,http://localhost:4174`。
- 成功响应与错误响应都带 `Access-Control-Allow-Origin`（仅允许的 Origin）与 `Vary: Origin`。
- `OPTIONS` 预检返回 204，允许 `GET, HEAD, POST, PATCH, PUT, OPTIONS` 与 `Content-Type`。
- 媒体响应同样带允许来源头；只接受 `GET` / `HEAD`。

## 2. 健康检查

### `GET /api/health`

```json
{ "ok": true, "service": "frameforge-api", "schemaVersion": 1 }
```

## 2.1 本地媒体

### `GET /api/media/:attemptId`

- `attemptId` 是不透明样例 id；路由只按它查找项目，不接受项目、组别、take、文件名或任意文件路径。
- 只服务 `sample.kind = "file"` 的 attempt；`sample.value` 必须是相对于 `FRAMEFORGE_MEDIA_ROOT` 的路径。
- 只读素材根目录内的普通文件；绝对路径、`..`、空路径、根目录外 symlink 与未知扩展名均返回 404。
- 未配置素材根目录返回 503 `media_root_unconfigured`；根目录不可读返回 503 `media_root_unavailable`。
- 支持单段 `Range`：`bytes=start-end`、`bytes=start-`、`bytes=-suffix`；成功返回 206、`Accept-Ranges: bytes`、`Content-Range`、`Content-Length` 与正确 MIME。
- 非法 / 多段 / 越界 Range 返回 416，并带 `Content-Range: bytes */<size>`。
- `HEAD` 返回相同头，无响应体；`GET` 使用文件流，不把整个文件读入内存。
- 响应不暴露项目名、arm、take、文件名；盲评页面只使用该路由播放。

### 示例

```http
GET /api/media/attempt-…
Range: bytes=0-1023

HTTP/1.1 206 Partial Content
Accept-Ranges: bytes
Content-Range: bytes 0-1023/5409570
Content-Length: 1024
Content-Type: video/mp4
```

## 3. 项目集合

### `GET /api/projects`

```json
{
  "projects": [
    {
      "id": "project-…",
      "name": "未命名项目",
      "shotCount": 3,
      "updatedAt": "2026-12-02T08:40:47.000Z",
      "revision": 4
    }
  ]
}
```

按 `updatedAt` 降序。

### `POST /api/projects`

请求：

```json
{ "name": "新项目", "scriptText": "可选初始剧本" }
```

- `name` 省略时为“未命名项目”；空字符串拒绝。
- 返回 201 `{project, revision:1}`。

## 4. 单个项目

### `GET /api/projects/:id`

返回 `{project, revision}`；不存在返回 404。

### `PATCH /api/projects/:id`

轻量修改名称或剧本：

```json
{ "expectedRevision": 4, "name": "新名字" }
```

- 至少提供 `name` 或 `scriptText`。
- 已有镜头时，若 `scriptText` 与当前不同，返回 400 `validation_error`，`details.reason = "script-change-requires-resplit"`。必须走重拆流程，避免 `source` 偏移失效。
- 成功返回 `{project, revision}`。

### `PUT /api/projects/:id`

兼容完整项目写入通道：

```json
{
  "expectedRevision": 4,
  "project": { "schemaVersion": 1, "id": "project-…", "…": "完整 Project" }
}
```

- `project.id` 必须等于 URL id。
- 服务端重新执行 `normalizeProject`（含 M1 严格校验）。
- 成功返回 `{project, revision}`。
- 页面用于名称、目标镜头、资产、样片、盲评等非专用写操作。

## 5. 初始拆镜

### `POST /api/projects/:id/split`

```json
{
  "expectedRevision": 4,
  "scriptText": "第一场 …"
}
```

- 仅当项目当前没有镜头时允许。
- 服务端调用共享 `splitScript`，设置 `scriptText` / `shots`、清空目标清单、归一化并写入。
- 返回：

```json
{
  "project": { "…": "完整 Project" },
  "revision": 5,
  "warnings": []
}
```

- 已有镜头返回 409 `resplit-not-supported`；整本重拆使用页面预览 + `PUT`。

## 6. 单镜保存

### `PATCH /api/projects/:id/shots/:shotId`

```json
{
  "expectedRevision": 5,
  "expectedShotRevision": 1,
  "patch": {
    "title": "第一场｜……",
    "fields": { "subject": "林夏", "action": "推开门", "…": "全字段" },
    "checks": [{ "id": "check-subject", "label": "主体外观与剧本一致" }],
    "lockedFields": ["subject"],
    "referenceIds": []
  }
}
```

- 同时校验项目 revision 与镜头 revision。
- 调用共享 `updateShot`；成功后才写文件。
- 返回：

```json
{
  "project": { "…": "完整 Project" },
  "shot": { "…": "更新后的 Shot" },
  "revision": 6,
  "warnings": []
}
```

- 镜头 revision 冲突：409，`details` 同时包含 `expectedRevision / actualRevision` 与 `expectedShotRevision / actualShotRevision`。
- 已有盲评的镜头修改 checks 返回 400 `validation_error`（`reason: "checks-locked-by-review"`）。

## 7. 单镜重抽

### `POST /api/projects/:id/shots/:shotId/reroll`

```json
{
  "expectedRevision": 6,
  "expectedShotRevision": 2,
  "patch": { "fields": { "…": "可选；先保存的表单" }, "lockedFields": ["subject"] }
}
```

- 在同一个项目锁与同一个事务里：先应用可选 `patch`，再重抽未锁定字段。
- 任一步失败都不写文件、不提升 revision。
- 返回：

```json
{
  "project": { "…": "完整 Project" },
  "shot": { "…": "新 Shot" },
  "revision": 7,
  "changedFields": [{ "key": "action", "before": "…", "after": "…" }],
  "warnings": []
}
```

## 8. 导入

### `POST /api/projects/import`

```json
{ "project": { "schemaVersion": 1, "…": "完整 Project" }, "replace": false }
```

- 先执行 `normalizeProject`，保留项目内镜头 / 资产 / attempt / review 的 id。
- 项目 id 已存在且 `replace` 不为 `true`：分配新的项目 id 后创建，返回 201。
- `replace: true`：覆盖同 id 项目，服务端 revision 在原 revision 上 +1。
- 页面“导入项目”与“迁移本机旧项目”走此接口；“新建项目”走 `POST /api/projects`。

## 9. 评分

### `GET /api/projects/:id/score`

```json
{
  "metrics": {
    "targetShotIds": ["shot-…"],
    "byArm": { "A": { "…": "…" }, "B": { "…": "…" } },
    "combined": { "…": "…" },
    "historical": { "candidates": 2, "reviewed": 1, "hits": 1, "misses": 0, "unreviewed": 1 },
    "historicalNote": "历史候选只做盲评记录与揭晓，不计首抽，也不进入 A/B 合并指标。",
    "note": "样本量较小，仅作描述性比较。"
  },
  "revision": 7
}
```

`metrics` 由共享 `computeMetrics` 计算，与页面统计、`scripts/score.mjs` 使用同一口径。`byArm` 与 `combined` 只统计 `attemptMode = "ab"`；`historical` 单独计数，`arm/take` 为空不参与首抽或合并分母。

## 10. 幂等、原子性与失败语义

- `GET` 无副作用；`POST /split` 携带项目 revision，同一 revision 重复提交的第二次会因 revision 不匹配返回 409，不会双重写入。
- 单镜保存 / 重抽是单事务；校验、冲突或重抽失败时不写文件。
- 文件写入使用临时文件 + `rename`；见 `backend/store.mjs`。
- 导入 id 冲突默认新建，不静默覆盖。
- 所有成功写入都会提升服务端项目 revision。
