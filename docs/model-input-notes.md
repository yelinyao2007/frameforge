# 模型输入调研笔记

更新日期：2026-12-02
范围：FrameForge `manual-text` profile 的提示词与参数映射。本文只记录公开资料调研，不包含付费调用或真实生成结果。

## 1. 证据说明

- **事实**：官方文档明确写出，或本次可读取的官方页面原文。
- **推断**：由事实映射到本项目字段、界面或实验流程的设计判断，尚不代表模型厂商承诺。
- **待验证**：型号 / 版本差异、页面不可访问、未做实际生成验证的部分。

本次复核状态：

- Kling 官方指南可读取，公式、5/10 秒与三种画幅与下方结论一致。
- OpenAI Sora 停服公告可读取，停服日期与下方结论一致。
- Runway Gen-4 指南返回 HTTP 403，Veo 参考页抓取失败；这两节采用任务提供的官方指南摘要，保留来源链接，结论标记为「待再次人工复核」。

## 2. 模型结论

### 2.1 Runway Gen-4

来源：[Gen-4 Video Prompting Guide](https://help.runwayml.com/hc/en-us/articles/39789879462419-Gen-4-Video-Prompting-Guide)（2026-12-02 复核返回 403）

**事实（来自任务提供的官方指南摘要）**

- 提示词应聚焦单个场景、一个连续动作，避免在一段提示中堆叠多个场景或事件。
- 使用正向描述表达希望出现的画面；Gen-4 不支持负向提示。
- 支持 5 秒 / 10 秒时长。

**对本项目的推断**

- `prompt` 保持单镜、单事件，正文字段只写希望出现的画面，不把负向词写进正向提示。
- `negativePrompt` 为空时不应阻止编译；对 Gen-4 使用者，warning 中「不支持时可忽略」的提示应与该能力一致。
- 我们的通用时长范围是 2–15 秒，但 Gen-4 需要按 5/10 秒设置；这属于参数层的人工映射，不应写进 prompt。

**待验证**

- 具体 Gen-4 版本、画幅支持和提示词长度上限需按账号内模型说明再次确认。
- 本次未调用 Gen-4 生成样片，无法验证首抽效果。

### 2.2 Kling

来源：[Kling Text-to-Video Prompt Guide](https://kling.ai/quickstart/text-to-video-prompt-guide)（2026-12-02 可读取）

**事实**

- 官方给出的提示词公式为：`Subject + Subject Movement + Scene + (Camera Language + Lighting + Atmosphere)`，其中括号部分为可选项。
- 主体描述可包含外观、发型、服装、面部特征与体态；主体运动直接、简洁，适合 5 秒视频。
- 场景描述应简洁，交代前景、背景与环境。
- 支持 5 秒 / 10 秒视频，画幅支持 16:9、9:16、1:1。
- 页面把镜头语言（景别、景深、角度等）与镜头运动控制区分开。

**任务摘要补充（建议再次人工复核）**

- 建议只保留一个主运镜，避免同一镜头内堆叠多种相机运动。

**对本项目的推断**

- `subject / action / scene` 与 Kling 的核心公式直接对应；`framing / camera / lighting / style` 对应可选的镜头语言与氛围信息。
- 我们的 `camera` 是单选字段，天然限制为单主运镜，适合该公式。
- 通用 profile 含 4:3，但 Kling 公开指南只列 16:9 / 9:16 / 1:1；导出到 Kling 时应选支持画幅。
- 5/10 秒与通用 2–15 秒范围不完全重合，仍需在外部模型中手动设时长。

**待验证**

- 「单主运镜」在具体 Kling 版本中的约束强度。
- 中文提示词的稳定性、提示词长度上限与不同模型版本的差异。

### 2.3 Veo

来源：[Vertex AI Veo video generation](https://cloud.google.com/vertex-ai/generative-ai/docs/model-reference/veo-video-generation)（2026-12-02 抓取失败）

**事实（来自任务提供的官方文档摘要）**

- 提示词推荐描述主体、背景、动作与风格；可选补充运镜、构图与氛围。
- 请求参数包含 `negativePrompt`、`aspectRatio`、`durationSeconds`。
- 参考图最多支持 3 张主体参考图 + 1 张风格参考图。

**对本项目的推断**

- `subject / scene / action / style` 与 Veo 的主体、背景、动作、风格结构一致；`camera`（运镜）、`framing`（构图）和 `lighting`（氛围）可作为可选补充。
- `negativePrompt` 可直接映射到 Veo 参数；`durationSec` 与 `aspectRatio` 应留在 `parameters`，不能混入 prompt。
- `referenceIds` 目前只在本地记录关联，不上传、不校验型号；Veo 的 3 主体 + 1 风格上限不能由当前 packet 强制保证。

**待验证**

- 该参数与参考图上限适用的 Veo 具体版本，以及当前 Vertex AI 请求字段是否有更新。
- 参考图数量、格式、画幅与时长枚举需按实际 API 文档确认。
- 本次未调用 Veo，中文 prompt 与参数组合的效果未知。

### 2.4 Sora（历史资料）

来源：[What to know about the Sora discontinuation](https://help.openai.com/en/articles/20001152-what-to-know-about-the-sora-discontinuation)（2026-12-02 可读取）

**事实**

- Sora 网页与 App 体验已于 2026-04-26 停服。
- Sora API 已于 2026-09-24 停服。
- 官方公告提供内容导出与数据处理说明。

**对本项目的推断**

- 不应把 Sora 作为当前可用的默认目标，也不应在产品中承诺 Sora 接入。
- 仅保留历史调研记录，供解释旧资料或迁移限制；新实验应选择仍在服务的模型。

## 3. `manual-text` 字段映射

| packet 字段 | 去向 | 说明 |
| --- | --- | --- |
| `subject` | `prompt` 主体 | 主体外观、身份、服装等可识别信息 |
| `action` | `prompt` 动作 | 单镜单事件，避免多事件拼贴 |
| `scene` | `prompt` 场景 | 地点、时间、天气、环境 |
| `framing` | `prompt` 景别 | 与 `camera` 合并为一行；空值省略 |
| `camera` | `prompt` 运镜 | 保持单一主运镜，与景别合并；空值省略 |
| `lighting` / `style` | `prompt` 光线 / 风格 | 合并为一行；空值省略 |
| `notes` | `prompt` 补充 | 对白、道具、连续性；空值省略 |
| `durationSec` | `parameters.durationSec` | 不进入 prompt |
| `aspectRatio` | `parameters.aspectRatio` | 不进入 prompt |
| `negative` | `negativePrompt` | 不进入正向 prompt；为空时条件式 warning |
| `referenceIds` | packet 引用清单 | 仅本地资产 ID，不上传、不推断模型上限 |
| `profileId` / `profileVersion` | packet 元信息 / `parameters` | 页面参数摘要显示 `manual-text v1` |

**统一原则（推断）**

1. prompt 只描述画面，不混入生成控制参数。
2. 空槽位不输出占位符，避免模型把「未填写」当作画面内容。
3. 缺失必填画面字段仍要 warning，因为警告用于帮助操作者修正输入，而不是伪造内容。
4. 负向提示保持独立字段，是否使用由目标模型能力决定。
5. 页面在复制 prompt 前展示 `5s · 16:9 · manual-text v1` 一类摘要，减少「复制了提示词却忘记设参数」。

## 4. 仍待验证

- Runway 与 Veo 官方页面本次未能直接读取，需再次确认最新文案与参数枚举。
- 各模型对中文提示词、最大提示词长度、画幅与时长枚举的支持差异。
- Kling 单主运镜约束及具体模型版本。
- Veo 参考图「3 主体 + 1 风格」的适用范围与资产格式要求。
- 所有结论均未经过付费生成或少样本盲评验证，不能据此宣称首抽命中率提升。

## 5. 来源

- Runway：<https://help.runwayml.com/hc/en-us/articles/39789879462419-Gen-4-Video-Prompting-Guide>
- Kling：<https://kling.ai/quickstart/text-to-video-prompt-guide>
- Veo：<https://cloud.google.com/vertex-ai/generative-ai/docs/model-reference/veo-video-generation>
- Sora 停服公告：<https://help.openai.com/en/articles/20001152-what-to-know-about-the-sora-discontinuation>
