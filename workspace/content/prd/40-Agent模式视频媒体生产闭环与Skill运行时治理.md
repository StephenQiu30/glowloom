# Agent 模式视频媒体生产闭环与 Skill 运行时治理

> 2026-12-07 · 产品评审稿。主设计为[设计57](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md)，需求来源为[需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md)。跨领域依赖：[设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/56-Agent意图识别与工具调用及任务编排架构设计.md) · [PRD39 · Agent 意图识别与工具调用及任务编排](39-Agent意图识别与工具调用及任务编排.md) · [PRD34 · Agent 服务架构重构与技术选型](34-Agent服务架构重构与技术选型.md) · [PRD35 · AI 短剧制作多 Agent 编排](35-AI短剧制作多Agent编排.md)。实施计划：`Plan 待立项（待确认）`。

## 1. 产品目标与成功指标

[连续对话样例](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#conversation-media)与[同题比较方法](../research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#comparison)用于评审如何识别用户意图、引用正确版本及报告真实进度。以下指标为验收目标，已有证据见[隔离复验](../research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#repro)。

打通织光（Glowloom）**Agent 模式下的视频/图片媒体生产端到端闭环**，并彻底治理 33 个内置 Skill 与编排运行时的稳定性隐患，让创作者在对话工作台、无限画布与短剧工作室中实现 **“自然语言发起（含参考图/首尾帧）→ 精准调工具与 Skill → 清晰报价审批 → 对话内实时看进度与直接播放成片 → 一键采用回画布”** 的无缝体验。

| 目标维度 | 成功指标与定义 | 观察范围与数据来源 | 通过标准 |
| --- | --- | --- | --- |
| Agent 视频/图生视频可用性 | Agent 模式成功完成文生视频、图生视频、首尾帧及批量视频报价并确认的比例 | 全部 `video.generate` / `image.generate` Agent 报价与确认记录 | `media_inputs` 报价、分镜确认、画布快照回归测试 100% 通过 |
| 内置 Skill 工具可用率 | 勾选任意内置方法型 Skill 或 `canvas-scene-builder` 后，MCP 工具正常可用且不崩溃的比例 | 全量 33 个内置 Skill 运行时回归矩阵 | `canvas-scene-builder` 与方法型 Skill 崩溃率 = `0%`，工具误清空率 = `0%` |
| 审批后对话内成片可见率 | 创作者批准单条/批量媒体生成方案后，在当前对话流直接看到进度条、视频播放器与采用按钮的比例 | 对话工作台与画布对话侧栏 | 单条与批量确认后对话内渲染率 = `100%`，审批前误报“暂无可预览结果”次数 = `0` |
| 意图命中与上下文 Token 节省 | 自然语言视频诉求命中 `media_generation` 的比例 + `direct` 纯问答输入 Token 降幅 | `context_manifests.manifest.orchestration` 审计日志 | 常见中文视频/图片表达规则命中率 ≥ 95%，`direct` 轮次节省约 4,000–5,000 Token |

## 2. 目标用户、使用场景和关键旅程

### 2.1 目标角色与权限差异

- **个人创作者 / 导演 / 编剧**：在对话页或画布侧栏直接说“帮我把镜头 1 生成 5 秒视频”或上传一张首帧图说“让画面动起来，镜缓慢推进”，无需手动翻找复杂参数或离开对话去任务列表翻找结果；勾选 `canvas-scene-builder` 或 `short-drama-produce` 等技能时工具完整可用。
- **团队协作者**：在团队项目内发起图生视频/首尾帧生成时，系统严格校验所引用的项目素材与主体归属权限，团队只读成员无法越权生成或写回协作画布。

### 2.2 关键用户旅程

1. **旅程 A：自然语言一键发起视频生成（文生/图生/首尾帧）并在对话内直接播放**
   - 创作者上传首帧图（或引用画布节点）并输入：“帮我把镜头 1 生成 5 秒竖屏视频，镜头缓慢推近主角眼神”。
   - Agent 自动识别为 `media_generation`，调用 `catalog_models` 查出支持 `image2video` 的可用视频模型，携带 `media_inputs: [{ role: "first_frame", media_asset_id }]` 调用 `operation_quote` 与 `operation_propose`。
   - 对话流呈现清晰报价卡片（模型、模式、提示词、参数与预估费用，不再误显示“暂无可预览结果”）；创作者点击「批准方案」后，对话流原位出现任务进度卡片，渲染完成后直接内嵌播放 9:16 视频并提供下载与「采用到画布」。
2. **旅程 B：复合任务推进到计费审批步优雅挂起**
   - 创作者输入：“先核查第 1 集主角服装设定，再帮我生成一段 5 秒开场视频”。
   - `TaskPlanCard` 展示 2 步计划：第 1 步取证完成后自动标记「已完成」；第 2 步发起视频报价审批时状态实时切为「等待确认」（不再卡死在旋转的「执行中」）。
3. **旅程 C：勾选 `canvas-scene-builder` 或 `short-drama-produce` 稳定交付**
   - 创作者在对话/画布中手动勾选 `canvas-scene-builder` 要求“把三幕结构画到画布上”，系统稳定调用 `canvas_inspect` 与 `canvas_create_scene` 实时同步画布节点，不再报 `domain_dependency_unavailable`。
   - 创作者勾选 `short-drama-produce` 发起批量生成时，完整保留 `catalog_models`、`operation_batch_quote` 与 `operation_batch_propose` 工具能力。

## 3. 交付范围、优先级与非目标

| 批次 | 交付项 | 关联规格与主设计 | 价值说明 |
| --- | --- | --- | --- |
| **首批（P0 + P1）** | Go MCP `media_inputs` 透传、分镜确认 `ConfirmKey` 修复、画布 `RunSnapshot` 兼容 | `FR-MEDIA-01`、`FR-MEDIA-02` · [设计57 §4.1](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#go-mcp-media) | 彻底打通 Agent 图生视频、首尾帧、分镜生成与画布会话稳定性 |
| **首批（P0 + P1）** | Skill 运行时全量治理（防清空工具、`canvas-scene-builder` 修复、生产兜底、防止单项偏置、技能清单纳管预算、清理 `canvas-drafts.helper.ts`、`short-drama-produce` 协议升级） | `FR-MEDIA-04`、`FR-MEDIA-05` · [设计57 §4.2](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#skill-runtime-governance) | 根治 33 个 Skill 运行时隐患并节省 `direct` 轮次约 5K Token |
| **首批（P0 + P1）** | 意图正则扩展、全量 Go MCP 工具白名单对齐、DAG `waiting_approval` 同步、`context_manifests` 完整落库、`shot_delivery` 门禁 | `FR-MEDIA-03`、`FR-MEDIA-06`、`FR-MEDIA-07` · [设计57 §4.3](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#orchestration-hardening) | 消除自然语言漏匹配、工具误裁与审批/审计断层 |
| **首批（P0 + P1）** | 前端对话内单条/批量视频任务实时播放、报价卡片去误导、`onAdopt` 采用回画布、`params.ratio` 画幅修复与 `generationKind` 可选 Skill | `FR-MEDIA-08` · [设计57 §4.4](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#frontend-video-loop) | 闭环创作者端到端可见、可播、可用的视频创作体验 |
| **二期（P2，待确认）** | 静态 `PipelineRegistry` 显式调用增强、Temporal `waiting_delivery` 自动写回画布节点开关 | `OPEN-MEDIA-01` · [设计57 §1.3](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#13-不可违背的架构约束与未知项) | 进一步拓展长时异步自动化落画布能力 |

### 明确非目标

1. **不做绕过人工确认的自动扣费生成**：任何图生/视频/配音生成均保持 Temporal HITL 报价确认。
2. **不新增数据库表或表字段**：保持零 DDL 改造。
3. **不在本次为 `shot_delivery` 新建全套 Temporal 交付状态机**：先在工具策略层安全门禁隔离，防止误调触发屏障死锁，后续按专项需求接入。

## 4. 功能行为、业务规则、关键状态和异常

### 4.1 核心业务规则

| 规则 ID | 规则内容 | 异常与兜底 |
| --- | --- | --- |
| `BR-MEDIA-01` | 方法型 Skill（发布态 `allowedTools = []`）表示“贡献创作方法与参考资料，不额外收紧宿主工具”，不得清空当前角色的合法 MCP 工具集。 | 仍严格受 `ToolPolicyService` 四重权限交集与 `ToolOrchestratorService` 意图裁剪约束。 |
| `BR-MEDIA-02` | `operation_quote` / `operation_batch_quote` 传入的 `media_inputs` 必须指向当前项目内已归档且有权限读取的 `media_asset_id`。 | 越权或无效素材由 Go 网关直接拒绝，不冻结报价。 |
| `BR-MEDIA-03` | 审批前（`waiting_approval`）仅展示清晰报价信息与费用；审批通过（`run.completed`）后展示单条/批量生成任务进度、视频播放器与采用操作。 | 若确认结果异常（`execution_outcome_unknown`），保持原核对提示不重复提交。 |
| BR-MEDIA-04 | 只依据当前项目授权目录匹配 Skill | 单选一项后再新开会话，仍能推荐其他相关项，无匹配不强推 |
| `BR-MEDIA-05` | 复合任务（`planned_dag`）推进到计费提案步时，步骤状态必须切为 `waiting_approval`，不得停留在 `running` 或静默失败。 | 用户驳回计费提案后保留前序已完成步骤成果并如实告知。 |

<a id="media-ac"></a>

## 5. 可观察验收标准

- **`AC-MEDIA-01`（多参考视频报价）**：Agent 调用 `operation_quote` / `operation_batch_quote` 传入 `media_inputs: [{ role: "first_frame", media_asset_id }]` 时，Go MCP 正常解码并透传至统一网关完成报价；传入跨项目素材 ID 被拒绝。
- **`AC-MEDIA-02`（分镜确认与画布快照）**：为带 `source.shot_id` 的分镜报价执行 `confirmOperation` 返回成功（不再报 `ErrConflict`）；画布会话内无 `source` 报价确认后读取 `RunSnapshot` 正常返回（不再报 `ErrNotFound`）。
- **`AC-MEDIA-03`（自然语言视频路由与工具全量对齐）**：输入“帮我把镜头1生成5秒视频”命中 `media_generation` 域，且裁剪后的工具集包含 `catalog_models`、`operation_quote`、`operation_propose`、`operation_task`、`media_list`、`canvas_inspect`；不包含 `operation_confirm`、`operation_batch_confirm`、`shot_delivery_*`。
- **`AC-MEDIA-04`（Skill 零崩溃与零误清空）**：① 勾选 `short-drama-produce` 或 `short-drama-video-prompts` 时，MCP 业务与画布工具正常可用（非空）；② 勾选 `canvas-scene-builder` 时，`canvas_inspect` 与 `canvas_create_scene` 通过 Schema 与读写效应校验；③ `businessGrpcAddr` 已配置且 DB 为空时，仍自动加载全部 33 个内置 Skill。
- **`AC-MEDIA-05`（防投毒、预算纳管与完整审计）**：① 单 Skill 运行后 `indexSkills` 写入全量目录而非 1 条；② `direct` 问答不注入 33 Skill 清单；③ `planned_dag` 触发 `operation_propose` 时发射 `plan.step.updated (waiting_approval)`；④ 结束后的 `agent.context_manifests` 包含 `taskPlanId`、`planStepCount`、`replanCount`、`criticAdjusted`。
- **`AC-MEDIA-06`（前端对话内视频闭环）**：① `waiting_approval` 提案卡片不再显示“暂无可预览结果”；② 单条与批量批准完成后，`ConversationThread` 自动将 `run.completed` 中全部 `operation_id` 渲染为 `<ConversationResults>`（支持实时轮询进度与播放视频）；③ Seedance/Ark 使用 `params.ratio` 时视频画幅比例正确；④ `generationKind` 模式下未手动勾选 Skill 亦可提交请求。

---

[PRD 导航](00-PRD导航.md) · [需求39](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md) · [主设计57](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md)
