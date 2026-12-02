# 帧序工坊 FrameForge

把剧本拆成可独立投喂视频模型的镜头；每个镜头可编辑、锁字段、单独重抽；用真实样片的盲评比较「A 原剧本直投」与「B 拆镜输入」的首抽命中率。

这是 Qoder 比赛版：零 npm 依赖、原生 HTML/CSS/ESM、离线优先。页面、测试与评分脚本共用同一套数据契约。

## 快速开始

要求 Node.js >= 20，无需安装依赖：

```bash
npm start
```

打开 `http://127.0.0.1:4173/`（入口 `/src/web/`）。默认端口 4173，可用 `PORT` 环境变量覆盖。

首次使用：

1. 在「剧本与拆镜」粘贴剧本，或点「载入样例剧本」；
2. 点「整本拆镜」；
3. 进入「镜头工作台」检查字段、锁定需要固定的项、重抽未锁定项；
4. 到「样片与盲评」登记 A/B 样片，开始盲评；
5. 在统计区导出评分数据，用独立脚本复算。

也可以直接导入 `harness/sample-project.json` 体验已拆好的样例。

## 能力

- **确定性拆镜**：识别场标题、段落、对白、动作与句末标点；重复文本用字符偏移消歧；结果可复现。
- **单镜编辑**：11 个结构化字段、每个镜头可自定义验收 checks、参考资产关联、版本历史。
- **锁字段与重抽**：重抽只动未锁定字段，其他镜头不受影响；保存使用 `expectedRevision`，冲突时拒绝覆盖并展示差异。
- **整本重拆**：先显示保留 / 新增 / 移除预览；移除需确认；匹配镜头保留编辑与锁定。
- **模型输入 packet**：`manual-text` profile 组装 prompt、负向提示、参数与 checks；可复制 / 下载；只纳入本镜勾选的参考资产。
- **真实样片盲评**：A = 整本剧本，B = 镜头 packet；登记时冻结输入快照；盲评打乱顺序、隐藏组别，并临时隐藏可能泄露组别的区域。
- **验收统计**：B / A 首抽命中率（原始 hits / 已登记首抽）、noAttempt / 未盲评、全部尝试命中、至少一次命中的镜头数；目标镜头可显式指定。
- **本地优先**：localStorage 自动保存，项目 JSON 导入 / 导出；不发起网络请求、不上传样片、不调用付费视频 API。

## 验收路径

1. `npm test`：数据层、评分公式与 harness 一致性共 45 项测试。
2. `npm start`：真实页面入口，三块工作区均可操作。
3. 导入 `harness/sample-project.json`，按 `harness/experiment.freeze.json` 检查 3 个目标镜头。
4. 按 `harness/README.md` 登记 A/B、盲评、导出。
5. 用独立脚本复算：

   ```bash
   node scripts/score.mjs frameforge-score-<项目名>-<后缀>.json
   ```

6. 对照 `harness/scoring-example.md` 的期望值，确认公式口径。

详细实验协议见 `docs/harness.md`；本轮实际测试 / 浏览器烟测 / 提交记录见 `docs/qoder-development-log.md`。

## 目录

```text
.
├── src/
│   ├── lib/            共享核心（无 DOM、无依赖）
│   │   ├── model.js    数据契约、校验、JSON
│   │   ├── split.js    确定性拆镜与字段推导
│   │   ├── editing.js  保存 / 冲突 / 锁 / 重抽 / 重拆
│   │   ├── packet.js   manual-text packet
│   │   ├── review.js   样片、盲评、指标、导出
│   │   └── ids.js
│   └── web/            单页中文应用
│       ├── index.html
│       ├── styles.css
│       ├── app.js
│       └── favicon.svg
├── scripts/
│   ├── serve.mjs       零依赖静态服务器
│   └── score.mjs       独立评分脚本
├── test/               node --test
├── harness/            冻结实验、样例项目、模板、评分示例
├── docs/
│   ├── design.md
│   ├── harness.md
│   ├── model-input-notes.md
│   └── qoder-development-log.md
├── package.json
└── README.md
```

## 命令

```bash
npm start                              # 本地页面
npm test                               # node --test "test/*.test.js"
node scripts/score.mjs <文件>          # 独立评分，支持评分数据包 / 项目 JSON / JSONL
node scripts/score.mjs <文件> --json   # JSON 输出
```

`score.mjs` 刻意不 import 页面的评分实现，用独立代码复算同一公式。

## 数据与隐私

- 数据只写入当前浏览器 localStorage（key：`frameforge.project.v1`）。
- 样片可留空、填 URL 引用或本地文件名引用；系统不上传、不下载、不读取视频文件。
- 项目 JSON 与评分导出由浏览器本地下载。
- 无服务器、无数据库、无鉴权、无外部字体或统计脚本。

## 比赛边界

- 不调用付费视频生成 / 转写 / 托管 API，不做自动投递。
- 不复刻旧双工具启动包。
- 不把人工盲评包装成自动质量模型；统计输出带小样本提示。
- 零 npm 依赖；Node 只使用内置模块。

## 已知限制

- 拆镜是规则启发式，不是语义理解；复杂剧本需要人工调整。
- 盲评由人工完成，没有自动视频质量评分；不包含统计显著性检验。
- 单项目本地存储受浏览器容量限制；大量 packetSnapshot 时请用项目 JSON 备份。
- 本轮没有真实付费跑批，因此仓库内没有真实视频样片；可用 `sample.kind = none` 完成输入侧与流程验收。

## 文档

- `docs/design.md`：架构、数据契约、拆镜 / 编辑 / 重拆 / packet / 盲评 / 指标、取舍与限制。
- `docs/harness.md`：实验协议、评分口径、导出复算、异常处理。
- `docs/model-input-notes.md`：Runway / Kling / Veo / Sora 的输入差异、事实与推断、字段映射和待验证项。
- `harness/README.md`：harness 文件与本地步骤。
- `harness/scoring-example.md`：独立评分示例期望值。
- `docs/qoder-development-log.md`：Qoder 实际开发记录、测试输出与提交哈希。
