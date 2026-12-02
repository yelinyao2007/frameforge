# 两分钟演示：历史候选可播放、可盲评、可揭晓、可恢复

本文给出两条可执行路径：

- **A. 本地授权素材**：使用 `FRAMEFORGE_MEDIA_ROOT` 下的真实 MP4 做盲评播放。素材不进入仓库、不上传。
- **B. 无素材兜底**：只用公开合成夹具 `test/fixtures/review-flow.json` 演示登记、盲评、揭晓、导出与恢复；样片全部为 `none` 或 `example.invalid` URL，不读取本地媒体。

两条路径都通过共享模型与 `ProjectStore` 写入本机 `.data/projects/`，页面不接触未规范化 JSON。

## 0. 启动

```bash
# 终端 A
npm run api

# 终端 B
npm run web
```

页面入口：`http://127.0.0.1:4173/src/web/`。

真实媒体路径额外需要：

```bash
# Git Bash
export FRAMEFORGE_MEDIA_ROOT="<本地授权素材根目录>"

# PowerShell
$env:FRAMEFORGE_MEDIA_ROOT = "<本地授权素材根目录>"
```

`npm run api` 与 `npm run seed:real` 必须能读取同一个 `FRAMEFORGE_MEDIA_ROOT`。

## A. 真实历史候选（约 2 分钟）

### 0:00–0:15 写入种子

```bash
npm run seed:real
```

预期输出包含：

```text
已创建真实案例项目：project-ye-gong-hao-long-seg4
模式：historical（2 条历史候选，arm/take 为空）
入口：http://127.0.0.1:4173/src/web/?project=project-ye-gong-hao-long-seg4
警告：历史候选不计首抽，也不进入 A/B 合并指标；没有生成记录，不声称提升。
```

种子只读取 `harness/real-case/manifest.json` 的段 4 文本切片与相对路径；视频只检查存在性和字节数，不哈希、不复制、不上传。默认不覆盖已有项目；重建加 `--replace`。

### 0:15–0:40 打开项目并确认口径

打开入口 URL。预期看到：

- 项目名「叶公好龙·段4历史候选」；
- 一条镜头，样例表有两行“历史候选”徽标；
- 统计区有虚线卡片「历史候选（不计首抽）」，并显示“历史候选只做盲评记录与揭晓，不计首抽，也不进入 A/B 合并指标”；
- 页面不把这两条写成 A/B 或首抽。

### 0:40–1:10 盲评中播放本地素材

在「样片与盲评」点击「开始盲评」（或等价入口）。盲评卡片预期：

- 出现 `<video controls>` 播放器，地址是 `/api/media/<不透明 attemptId>`；
- 卡片、页面文本和 URL 都不显示 `04.mp4`、`4-1.mp4`、`A/B`、`take`；
- 播放器可拖动进度条。网络面板应看到 `206 Partial Content`、`Accept-Ranges: bytes` 与 `Content-Range`；
- 页面对本地样片显示“本地授权样片经不透明媒体路由读取，不显示文件名、组别或 take”。

若 API 未配置素材根目录，播放器会返回 503，页面不会伪报“已记录”。

### 1:10–1:35 匿名评审与保存

对每条 check 选择“通过 / 不通过”，点「提交并查看下一条」。预期：

- 按钮先显示“保存中…”，服务端 PUT 成功后才提示“已保存”并进入下一条；
- 组别、标签、文件名仍隐藏；
- 保存失败时保留当前卡片并提示“本轮盲评未记录，请重试”，不会推进；
- 提交完成后刷新页面，已评条目仍在；重启 API 后再次刷新，盲评与项目 revision 从 `.data/projects/` 恢复。

### 1:35–2:00 揭晓、导出、独立复算

退出盲评批次后，在揭晓区预期看到：

- 两条“历史候选 1/2”“历史候选 2/2”；
- 来源与 provenance 显示“历史素材 · 无生成记录”；
- 统计中历史候选只计入 `historical` 桶，不计 A/B 首抽或合并指标。

点导出评分数据包与 JSONL，然后用独立脚本复算：

```bash
node scripts/score.mjs <导出的评分文件> --json
```

预期 `historical.candidates` 为 2；`combined` 只统计 A/B（此项目为 0），不会因 `arm/take` 为空报错。

## B. 无本地素材的公开合成兜底

```bash
npm run seed:demo
```

预期输出：

```text
已创建公开合成夹具项目：project-demo-public-fixture
模式：A/B 合成夹具，无真实媒体与生成记录
入口：http://127.0.0.1:4173/src/web/?project=project-demo-public-fixture
警告：这是公开合成夹具，不是真实生成；不声称任何效果提升。
```

打开入口 URL 后，按同样的「开始盲评 → 任意勾选 → 提交 → 揭晓 → 导出」流程操作。该项目的样片只有 `none` 与 `example.invalid` URL：

- 无样片卡片显示“无样片（仅输入对照）”；
- URL 样片在盲评期不显示原地址、不提供打开按钮；
- 揭晓后可看到 URL 引用与 A/B 组别；
- 页面顶部与项目名明确写“公开合成夹具 · 非真实生成”。

若没有浏览器、只想验证数据与评分：

```bash
npm test
node scripts/score.mjs <导出的项目或评分 JSON>
```

## 失败时的最短排查

| 现象 | 检查 |
| --- | --- |
| `缺少 FRAMEFORGE_MEDIA_ROOT` | 在两个终端都导出环境变量，或给 `seed:real` 传 `--media-root` |
| 种子提示项目已存在 | 用 `npm run seed:real -- --replace` 或 `npm run seed:demo -- --replace` |
| 视频 503 `media_root_unconfigured` | 启动 API 前设置 `FRAMEFORGE_MEDIA_ROOT` |
| 视频 404 | 路径必须相对素材根目录，且文件存在；不能是绝对路径、`..` 或文本文件 |
| 盲评提交提示保存失败 | API 未连接或 revision 冲突；恢复 API 后重试，或按页面提示重新加载 |
| 不显示“已记录”但服务端其实已写入 | 这属于响应丢失的边界情况；按页面提示重新加载，以服务端 revision 为准，不把它当作成功提示 |

## 边界与隐私

- 真实素材只在本机读取；公开仓库没有 MP4/PNG/SRT、剧本或提示词正文、绝对路径。
- 样例播放只暴露不透明 `attemptId`，不暴露项目名、组别、take、文件名。
- 历史候选没有生成记录，不声称提升、不付费生成、不外发素材。
- 公开合成夹具只用于流程兜底，不代表真实生成结果。
