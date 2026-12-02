# Harness 数据契约

本文件是 `harness/` 与页面交互用到的稳定字段说明。完整设计见 `docs/design.md`；所有文件均为项目内相对路径。

## 项目文件

`harness/sample-project.json` 可直接导入页面，顶层字段：

```json
{
  "schemaVersion": 1,
  "id": "project-…",
  "name": "项目名",
  "scriptText": "剧本原文",
  "rules": { "revision": 1, "profileId": "manual-text", "targetShotIds": ["shot-…"] },
  "shots": [],
  "assets": [],
  "attempts": [],
  "reviews": [],
  "createdAt": "ISO 时间",
  "updatedAt": "ISO 时间"
}
```

约束：

- `schemaVersion` 必须为 `1`。
- 镜头、资产、样例的 `id` 在项目内唯一。
- `rules.targetShotIds` 必须引用存在的镜头；为空时评分按全部镜头。
- `createdAt / updatedAt` 为 ISO 字符串。

## Shot

```json
{
  "id": "shot-…",
  "revision": 1,
  "title": "第一场｜…",
  "source": { "quote": "原文", "start": 14, "end": 54 },
  "sceneLabel": "清晨·旧公寓客厅",
  "fields": {
    "subject": "…", "action": "…", "scene": "…",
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

- `source.quote` 必须等于 `scriptText.slice(start, end)`；重复文本靠偏移区分。
- `fields` 固定 11 个键；`durationSec` 为 2–15 的整数；`aspectRatio` 为 `16:9 / 9:16 / 1:1 / 4:3`。
- 每个镜头至少一条 check，check id 在镜头内唯一。
- 保存 / 重抽 / 重拆导致 source 变化时 `revision` 加一，`history` 记录修订后字段快照。
- `lockedFields` 中的键在重抽与重拆保留时不被覆盖。

## Packet

页面导出的 packet 文件：

```json
{
  "shotId": "shot-…",
  "shotRevision": 1,
  "rulesRevision": 1,
  "profileId": "manual-text",
  "prompt": "…",
  "negativePrompt": "…",
  "referenceIds": [],
  "parameters": { "durationSec": 5, "aspectRatio": "16:9", "profileVersion": 1 },
  "checks": [{ "id": "check-subject", "label": "…" }],
  "warnings": []
}
```

- `profileId` 固定为 `manual-text`，`profileVersion` 为 1。
- `prompt` 只组装画面内容：主体、动作、场景、景别、运镜、光线、风格与 notes；空槽位直接省略，不输出「（未填写）」等占位符。必填画面字段为空时照常生成 warnings。
- 时长、画幅与 profile 版本不进入 `prompt`，只放在 `parameters`；页面在复制 prompt 前显示 `参数摘要`（如 `5s · 16:9 · manual-text v1`）。packet JSON 结构不变。
- `negativePrompt` 独立于 `prompt`。为空时 warning 说明：目标模型支持负向提示时可补充，不支持时（如 Runway Gen-4）可忽略。
- `referenceIds` 只包含本镜关联且项目中存在的资产。
- `warnings` 列出缺失字段、越界参数、偏移异常、资产丢失等；警告不阻止编译。

## Attempt

```json
{
  "id": "attempt-…",
  "shotId": "shot-…",
  "arm": "A",
  "take": 1,
  "source": "登记时固化的实际输入",
  "sample": { "kind": "none" },
  "packetSnapshot": {},
  "createdAt": "ISO"
}
```

- `arm` 为 `A`（原剧本）或 `B`（镜头 packet）。
- 同镜同组 `take` 不可重复；A/B 各自独立编号。
- `sample.kind` 为 `none / url / file`；非 `none` 必须带非空 `value`。
- B 组登记时冻结 `packetSnapshot`；之后编辑镜头不影响已登记样例。

## Review

```json
{
  "attemptId": "attempt-…",
  "blindId": "盲样-…",
  "items": [{ "checkId": "check-subject", "pass": true, "note": "可选" }],
  "overall": "hit",
  "reviewedAt": "ISO"
}
```

- 每个 attempt 最多一份 review。
- `items` 必须与该镜 checks 完全一致（不多、不少）。
- `overall` 由页面根据 items 推导，全部通过才为 `hit`。
- 盲评卡片仅使用 `blindId / shotTitle / take / sample / checks`；组别在批次结束后才显示。

## 评分数据包

页面「导出评分数据 JSON」：

```json
{
  "schemaVersion": 1,
  "kind": "frameforge-score-bundle",
  "exportedAt": "ISO",
  "note": "小样本提示",
  "project": {
    "id": "project-…",
    "name": "…",
    "rulesRevision": 1,
    "targetShotIds": ["shot-…"],
    "shots": [{ "id": "…", "title": "…", "checks": [] }],
    "attempts": [],
    "reviews": []
  }
}
```

`scripts/score.mjs` 也接受完整项目 JSON（顶层 `targetShotIds` 或 `rules.targetShotIds`）和盲评 JSONL。JSONL 每行字段：

```json
{
  "kind": "frameforge-review",
  "schemaVersion": 1,
  "projectId": "project-…",
  "blindId": "盲样-…",
  "attemptId": "attempt-…",
  "shotId": "shot-…",
  "shotTitle": "…",
  "arm": "A",
  "take": 1,
  "sample": { "kind": "none" },
  "items": [],
  "overall": "hit",
  "reviewedAt": "ISO"
}
```

JSONL 仅含已评审记录，目标镜头按出现过的 `shotId` 推断；正式复算优先使用评分数据包或完整项目 JSON。

## 冻结配置

`experiment.freeze.json` 的 `targets[].checks` 必须与样例项目对应镜头的 checks 一致；`budget.paidVideoCalls` 与 `budget.paidApiSpendCny` 固定为 0；`registrationOrder` 覆盖每目标 A/B take 1。该一致性由 `test/harness.test.js` 校验。
