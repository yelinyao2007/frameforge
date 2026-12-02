# 帧序工坊 FrameForge

把剧本拆成可独立投喂视频模型的镜头；每个镜头可编辑、锁字段、单独重抽；用真实样片的盲评比较「A 原剧本直投」与「B 拆镜输入」的首抽命中率。

这是 Qoder 比赛版：零 npm 依赖、原生 HTML/CSS/ESM。当前为本地前后端分离纵切：静态前端 + 权威 API + 文件持久化，页面、API、测试与评分脚本共用同一套数据契约。

## 快速开始

要求 Node.js >= 20，无需安装依赖。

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

已有本机旧版 localStorage 项目时，页面顶部会显示「迁移本机旧项目」。迁移成功后才删除旧 key；失败时旧数据保留。

## 进程与边界

```text
浏览器 127.0.0.1:4173
    │ fetch JSON
    ▼
API 127.0.0.1:8787
    ├── src/lib/*   共享领域层（无 DOM）
    └── .data/projects/<id>.json
```

- 浏览器只通过真实 HTTP API 读写项目；项目正文不写 localStorage。
- 静态服务器只提供 `src/`，不代理 `/api`，不提供 `.data`、`server`、`test`、`harness`、`.git`。
- API 是校验、命令执行、revision 与评分口径的权威；页面只做预览与交互。
- 本地演示无鉴权，只绑定 `127.0.0.1`；CORS 默认仅允许 `127.0.0.1:4173` 与 `localhost:4173`。

## 能力

- **确定性拆镜**：识别场标题、段落、对白、动作与句末标点；重复文本用字符偏移消歧；结果可复现。
- **单镜编辑**：11 个结构化字段、每镜自定义验收 checks、参考资产关联、版本历史。
- **锁字段与重抽**：重抽只动未锁定字段，其他镜头不受影响；服务端在同一事务中先应用表单再重抽。
- **整本重拆**：先显示保留 / 新增 / 移除预览；移除需确认；匹配镜头保留编辑与锁定；应用后整项目 PUT 到 API。
- **模型输入 packet**：`manual-text` profile 组装 prompt、负向提示、参数与 checks；可复制 / 下载；只纳入本镜勾选的参考资产。
- **真实样片盲评**：A = 整本剧本，B = 镜头 packet；登记时冻结输入快照；盲评打乱顺序、隐藏组别，并临时隐藏可能泄露组别的区域。
- **验收统计**：B / A 首抽命中率（原始 hits / 已登记首抽）、noAttempt / 未盲评、全部尝试命中、至少一次命中的镜头数；目标镜头可显式指定。
- **本地 API + 文件持久化**：项目级串行写、临时文件 + rename、启动恢复；保存使用服务端项目 revision 与镜头 revision，冲突拒绝覆盖。
- **本地优先**：不调用付费视频 API、不上传样片、不读取视频文件；项目 JSON 与评分导出由浏览器本地下载。

## 数据与 API

- 项目文件：`.data/projects/<encodeURIComponent(project-id)>.json`。
- 覆盖目录：`FRAMEFORGE_DATA_DIR=/path/to/data`。
- 覆盖 API 端口：`API_PORT=8787`。
- 覆盖静态端口：`PORT=4173`。
- 扩展 CORS：`FRAMEFORGE_CORS_ORIGINS=http://127.0.0.1:4174,http://localhost:4174`。
- 浏览器 API base 默认 `http://127.0.0.1:8787/api`，可在模块加载前设置 `globalThis.FRAMEFORGE_API_BASE`。

接口清单、错误码、CORS、导入与 revision 语义见 `docs/api-contract.md`；进程与失败策略见 `docs/architecture.md`。

## 验收路径

1. `npm test`：数据层、评分、harness、API 与静态边界共 52 项测试。
2. 启动 API 与页面，确认顶部显示本地 API 地址和服务端 revision。
3. 粘贴剧本 → 整本拆镜 → 修改并锁定字段 → 保存。
4. 停止 API、再启动同一数据目录，刷新页面；项目和锁定字段恢复。
5. 导入 `harness/sample-project.json`，按 `harness/experiment.freeze.json` 检查 3 个目标镜头。
6. 按 `harness/README.md` 登记 A/B、盲评、导出。
7. 用独立脚本复算：

   ```bash
   node scripts/score.mjs frameforge-score-<项目名>-<后缀>.json
   ```

8. 对照 `harness/scoring-example.md` 的期望值，确认公式口径。

详细实验协议见 `docs/harness.md`；本轮实际测试 / 浏览器验证 / 提交记录见 `docs/qoder-development-log.md`。

## 目录

```text
.
├── src/
│   ├── lib/            共享核心（无 DOM、无外部依赖）
│   │   ├── model.js    数据契约、严格校验、JSON
│   │   ├── split.js    确定性拆镜与字段推导
│   │   ├── editing.js  保存 / 冲突 / 锁 / 重抽 / 重拆
│   │   ├── packet.js   manual-text packet
│   │   ├── review.js   样片、盲评、指标、导出
│   │   └── ids.js
│   └── web/            单页中文应用
│       ├── index.html
│       ├── styles.css
│       ├── app.js
│       ├── api.js      浏览器唯一 API 入口
│       └── favicon.svg
├── server/
│   ├── main.mjs        本地 HTTP API（零依赖）
│   └── store.mjs       文件持久化与项目级串行写
├── scripts/
│   ├── serve.mjs       零依赖静态服务器（只服务 src/）
│   ├── dev.mjs         零依赖双进程启动器
│   └── score.mjs       独立评分脚本
├── test/               node --test
├── harness/            冻结实验、样例项目、模板、评分示例
├── docs/
│   ├── architecture.md
│   ├── api-contract.md
│   ├── design.md
│   ├── harness.md
│   ├── model-input-notes.md
│   └── qoder-development-log.md
├── package.json
└── README.md
```

## 命令

```bash
npm run dev                            # 同时启动 API + 静态前端
npm run api                            # 只启动 API
npm run web                            # 只启动静态前端
npm test                               # node --test "test/*.test.js"
node scripts/score.mjs <文件>          # 独立评分，支持评分数据包 / 项目 JSON / JSONL
node scripts/score.mjs <文件> --json   # JSON 输出
```

`score.mjs` 刻意不 import 页面的评分实现，用独立代码复算同一公式。

## 数据与隐私

- 项目数据写入本机 `.data/projects/` 文件；浏览器 localStorage 只保存 `frameforge.lastProjectId`，旧版项目 key 只读用于迁移。
- 样片可留空、填 URL 引用或本地文件名引用；系统不上传、不下载、不读取视频文件。
- 项目 JSON 与评分导出由浏览器本地下载。
- 无公网服务、无数据库、无鉴权、无外部字体或统计脚本。
- API 与静态服务器都只绑定 `127.0.0.1`。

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
- 本轮没有真实付费跑批，因此仓库内没有真实视频样片；可用 `sample.kind = none` 完成输入侧与流程验收。

## 文档

- `docs/architecture.md`：双进程边界、持久化、保存队列、迁移与失败恢复。
- `docs/api-contract.md`：接口、错误码、CORS、导入、revision 与事务语义。
- `docs/design.md`：架构、数据契约、拆镜 / 编辑 / 重拆 / packet / 盲评 / 指标、取舍与限制。
- `docs/harness.md`：实验协议、评分口径、导出复算、异常处理。
- `docs/model-input-notes.md`：Runway / Kling / Veo / Sora 的输入差异、事实与推断、字段映射和待验证项。
- `harness/README.md`：harness 文件与本地步骤。
- `harness/scoring-example.md`：独立评分示例期望值。
- `docs/qoder-development-log.md`：Qoder 实际开发记录、测试输出与提交哈希。
