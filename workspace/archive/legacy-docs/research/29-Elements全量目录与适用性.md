# assistant-ui Elements 全量目录与适用性

[四入口组件处置清单](28-对话与媒体创作组件处置清单.md) · [官方目录](https://www.assistant-ui.com/elements) · [上游仓库](https://github.com/assistant-ui/assistant-ui)

2026-12-21 按官方页面顺序逐项核对标题、详情地址和文档。14 组 151 项包含 129 个组件、组合与渲染示范及 22 个业务示例。编号用于本次对照，复查以链接为准。目录名中的 AUI 是官网标记，不能单凭它判断是否强制接入运行时。

**建议分布**　替换 14 项，候选 28 项，保留现有 25 项，不采用 62 项，示例 22 项。

“替换”只针对清单指定的展示部分，存在接入条件。“候选”在有真实数据和对应需求后再评估。“保留现有”表示沿用织光能力。“不采用”和“示例”不加入依赖。未接入的上游条目不计入本地删除项。

**接入读法**　“独立”指官方提供独立用法，可能需要项目受控状态，不能据此推断零依赖。“运行时”指目标功能依赖 AUI 上下文，文档中的替代写法不算同一组件。“局部”只取可独立使用的部分。“示例库”走上游生成式 UI 库。本文只做文档和接口核对，未验证渲染效果。

## Reasoning（6）

| 编号 | 官方条目                                                                       | 接入 | 建议     | 用途与取舍                                       |
| ---- | ------------------------------------------------------------------------------ | ---- | -------- | ------------------------------------------------ |
| 001  | [Loader](https://www.assistant-ui.com/elements/loading-state)                  | 独立 | 替换     | 等待首包时的加载指示，保留无障碍说明             |
| 002  | [Thinking indicator](https://www.assistant-ui.com/elements/thinking-indicator) | 独立 | 候选     | 等待模型响应时可用，不能推定正在推理             |
| 003  | [Streaming text](https://www.assistant-ui.com/elements/streaming-text)         | 独立 | 保留现有 | 当前 Markdown 与引用需增量更新，不能按词定时重播 |
| 004  | [Typing indicator](https://www.assistant-ui.com/elements/typing-indicator)     | 独立 | 不采用   | 与加载指示重复                                   |
| 005  | [Reasoning effort](https://www.assistant-ui.com/elements/reasoning-effort)     | 独立 | 不采用   | 无统一推理档位合同                               |
| 006  | [Guardrail notice](https://www.assistant-ui.com/elements/guardrail-notice)     | 独立 | 候选     | 服务明确拦截时展示，不能把普通失败标为违规       |

## Messages（12）

| 编号 | 官方条目                                                                   | 接入 | 建议     | 用途与取舍                               |
| ---- | -------------------------------------------------------------------------- | ---- | -------- | ---------------------------------------- |
| 007  | [Message pair](https://www.assistant-ui.com/elements/message-pair)         | 独立 | 保留现有 | 纯文字气泡无法独立承载多段产物和审批     |
| 008  | [Message branches](https://www.assistant-ui.com/elements/message-branches) | 独立 | 不采用   | 重新生成记录不等同可切换分支             |
| 009  | [Message actions](https://www.assistant-ui.com/elements/message-actions)   | 独立 | 保留现有 | 评分等回调必填，现有复制和重试按权限展示 |
| 010  | [Error state](https://www.assistant-ui.com/elements/error-state)           | 独立 | 替换     | 可确定失败的消息提示，保留原请求重试     |
| 011  | [Message queue](https://www.assistant-ui.com/elements/message-queue)       | 独立 | 不采用   | 不新增消息排队                           |
| 012  | [Edit a sent message](https://www.assistant-ui.com/elements/edit-message)  | 独立 | 不采用   | 暂无编辑后分支提交合同                   |
| 013  | [Feedback dialog](https://www.assistant-ui.com/elements/feedback-dialog)   | 独立 | 不采用   | 暂无评价回执                             |
| 014  | [Stopped run](https://www.assistant-ui.com/elements/stopped-run)           | 独立 | 保留现有 | 需要继续和丢弃回调，不能据此扩展停机操作 |
| 015  | [Timestamps](https://www.assistant-ui.com/elements/day-separator)          | 独立 | 候选     | 已有时间字段才显示消息时间               |
| 016  | [Speaker identity](https://www.assistant-ui.com/elements/speaker-identity) | 独立 | 候选     | 多角色对话才显示发言身份                 |
| 017  | [Regenerate with](https://www.assistant-ui.com/elements/regenerate-menu)   | 独立 | 不采用   | 切换模型后重做需要重新核价               |
| 018  | [Confidence](https://www.assistant-ui.com/elements/confidence-marker)      | 独立 | 不采用   | 不推算回答置信度                         |

## Tool use（13）

| 编号 | 官方条目                                                                   | 接入 | 建议     | 用途与取舍                               |
| ---- | -------------------------------------------------------------------------- | ---- | -------- | ---------------------------------------- |
| 019  | [Tool call](https://www.assistant-ui.com/elements/tool-call)               | 独立 | 候选     | 要求请求与结果文本，仅在有公开摘要时使用 |
| 020  | [Run activity](https://www.assistant-ui.com/elements/run-activity)         | 独立 | 替换     | 按运行聚合活动，沿用持久消息 ID          |
| 021  | [Tool timeline](https://www.assistant-ui.com/elements/tool-timeline)       | 独立 | 候选     | 需要顺序追踪时替代活动摘要，不能并列重复 |
| 022  | [Terminal block](https://www.assistant-ui.com/elements/terminal-block)     | 独立 | 不采用   | 不暴露终端日志                           |
| 023  | [Code diff](https://www.assistant-ui.com/elements/code-diff)               | 独立 | 不采用   | 无代码差异场景                           |
| 024  | [Reviewable diff](https://www.assistant-ui.com/elements/reviewable-diff)   | 独立 | 保留现有 | 镜头字段采纳按版本处理，不套代码评审     |
| 025  | [File tree](https://www.assistant-ui.com/elements/file-tree)               | 独立 | 不采用   | 项目资产不按代码文件树展示               |
| 026  | [Elicitation form](https://www.assistant-ui.com/elements/elicitation-form) | 独立 | 候选     | 工具有明确字段合同才收集补充信息         |
| 027  | [Server panel](https://www.assistant-ui.com/elements/mcp-server-panel)     | 独立 | 不采用   | 不展示底层服务控制台                     |
| 028  | [Tool failure](https://www.assistant-ui.com/elements/tool-error)           | 独立 | 候选     | 重试次数和跳过权限必须有事实来源         |
| 029  | [Permission grant](https://www.assistant-ui.com/elements/permission-grant) | 独立 | 不采用   | 不将单次审批扩为长期授权                 |
| 030  | [Computer use](https://www.assistant-ui.com/elements/computer-use)         | 独立 | 不采用   | 无计算机操作回放                         |
| 031  | [Code runner](https://www.assistant-ui.com/elements/code-runner)           | 独立 | 不采用   | 无代码执行沙箱                           |

## Knowledge（11）

| 编号 | 官方条目                                                                       | 接入 | 建议     | 用途与取舍                                       |
| ---- | ------------------------------------------------------------------------------ | ---- | -------- | ------------------------------------------------ |
| 032  | [Web search](https://www.assistant-ui.com/elements/web-search)                 | 独立 | 不采用   | 不将项目检索包装成网页搜索                       |
| 033  | [Inline citation](https://www.assistant-ui.com/elements/inline-citation)       | 独立 | 保留现有 | 证据按项目定位，不能替换为外部网址               |
| 034  | [Link preview](https://www.assistant-ui.com/elements/link-preview)             | 独立 | 候选     | 公开链接卡需校验来源，私有媒体禁用               |
| 035  | [Image generation](https://www.assistant-ui.com/elements/image-generation)     | 独立 | 保留现有 | 生成示例没有真实图片地址参数，保留真实占位与产物 |
| 036  | [Image gallery](https://www.assistant-ui.com/elements/image-gallery)           | 独立 | 替换     | 多图浏览与灯箱，打开图片不改变选择               |
| 037  | [Retrieval chunks](https://www.assistant-ui.com/elements/retrieval-chunks)     | 独立 | 保留现有 | 检索片段必须保留项目证据与权限                   |
| 038  | [Document reference](https://www.assistant-ui.com/elements/document-reference) | 独立 | 候选     | 文档引用外观，保留原件访问检查                   |
| 039  | [Memory](https://www.assistant-ui.com/elements/memory-chips)                   | 独立 | 保留现有 | 记忆变更要区分个人与项目、确认与撤销             |
| 040  | [Research report](https://www.assistant-ui.com/elements/research-report)       | 独立 | 不采用   | 无通用研究报告交付                               |
| 041  | [Map](https://www.assistant-ui.com/elements/map-answer)                        | 独立 | 不采用   | 无地图任务                                       |
| 042  | [Geo map](https://www.assistant-ui.com/elements/geo-map)                       | 独立 | 不采用   | 无地理可视化任务                                 |

## Structured output（14）

| 编号 | 官方条目                                                                 | 接入 | 建议     | 用途与取舍                         |
| ---- | ------------------------------------------------------------------------ | ---- | -------- | ---------------------------------- |
| 043  | [Data table](https://www.assistant-ui.com/elements/data-table)           | 独立 | 候选     | 只读镜头摘要，编辑仍走镜头审阅     |
| 044  | [Number ticker](https://www.assistant-ui.com/elements/number-ticker)     | 独立 | 不采用   | 数字跳动不适合费用确认             |
| 045  | [Chart](https://www.assistant-ui.com/elements/chart)                     | 独立 | 不采用   | 当前无图表需求                     |
| 046  | [Media player](https://www.assistant-ui.com/elements/media-player)       | 独立 | 替换     | 对话音视频播放外观，需保留签名续期 |
| 047  | [Web preview](https://www.assistant-ui.com/elements/web-preview)         | 独立 | 不采用   | 不嵌入任意网页                     |
| 048  | [Diagram](https://www.assistant-ui.com/elements/diagram)                 | 独立 | 不采用   | 不新增图示渲染                     |
| 049  | [Flow graph](https://www.assistant-ui.com/elements/flow-graph)           | 独立 | 保留现有 | 画布由现有图编辑器负责             |
| 050  | [Activity graph](https://www.assistant-ui.com/elements/activity-graph)   | 独立 | 不采用   | 无活跃度统计                       |
| 051  | [Math](https://www.assistant-ui.com/elements/math-block)                 | 独立 | 不采用   | 无专门公式交付                     |
| 052  | [Spec sheet](https://www.assistant-ui.com/elements/spec-sheet)           | 独立 | 候选     | 只读参数快照，值来自真实任务       |
| 053  | [Comparison](https://www.assistant-ui.com/elements/comparison-card)      | 独立 | 候选     | 方案属性对照，不是图片滑杆         |
| 054  | [Timeline](https://www.assistant-ui.com/elements/timeline)               | 独立 | 候选     | 顺序展示制作里程碑，不承担剪辑     |
| 055  | [Job progress](https://www.assistant-ui.com/elements/job-progress)       | 独立 | 候选     | 有真实阶段和权重才展示，不编百分比 |
| 056  | [Score breakdown](https://www.assistant-ui.com/elements/score-breakdown) | 独立 | 不采用   | 无正式评分明细                     |

## Agents（15）

| 编号 | 官方条目                                                                         | 接入 | 建议     | 用途与取舍                               |
| ---- | -------------------------------------------------------------------------------- | ---- | -------- | ---------------------------------------- |
| 057  | [Agent plan](https://www.assistant-ui.com/elements/agent-plan)                   | 独立 | 保留现有 | 单个活动索引无法无损表达并行、跳过和审批 |
| 058  | [Subagent list](https://www.assistant-ui.com/elements/subagent-list)             | 独立 | 候选     | 存在可公开子任务时展示列表               |
| 059  | [Task card AUI](https://www.assistant-ui.com/elements/task-card)                 | 独立 | 替换     | 复杂计划步骤卡，跳过需单列原标签         |
| 060  | [Agent status AUI](https://www.assistant-ui.com/elements/agent-status)           | 独立 | 候选     | 单个执行者状态，不与任务进度重复         |
| 061  | [Approval card](https://www.assistant-ui.com/elements/approval-card)             | 独立 | 替换     | 仅单次同意与拒绝，不能代替报价或批量确认 |
| 062  | [Option list](https://www.assistant-ui.com/elements/option-list)                 | 独立 | 替换     | 有明确枚举的单步选项，收到服务回执再锁定 |
| 063  | [Question flow](https://www.assistant-ui.com/elements/question-flow)             | 独立 | 替换     | 多步问题与回答摘要，自由文本继续走原输入 |
| 064  | [Recommendation card](https://www.assistant-ui.com/elements/recommendation-card) | 独立 | 候选     | 推荐技能有真实来源才展示                 |
| 065  | [Artifact card](https://www.assistant-ui.com/elements/artifact-card)             | 独立 | 候选     | 成果摘要入口，保留正式下载与采用         |
| 066  | [Todo list](https://www.assistant-ui.com/elements/todo-list)                     | 独立 | 不采用   | 不再建立第二份计划清单                   |
| 067  | [Agent card](https://www.assistant-ui.com/elements/agent-card)                   | 独立 | 候选     | 有可选择的真实助手才展示                 |
| 068  | [Handoff](https://www.assistant-ui.com/elements/agent-handoff)                   | 独立 | 不采用   | 未定义用户可见的交接操作                 |
| 069  | [Background runs](https://www.assistant-ui.com/elements/background-inbox)        | 独立 | 保留现有 | 重新打开按原会话与任务恢复               |
| 070  | [Checkpoints](https://www.assistant-ui.com/elements/checkpoint-history)          | 独立 | 不采用   | 不提供任意历史回滚                       |
| 071  | [Schedule](https://www.assistant-ui.com/elements/schedule-card)                  | 独立 | 不采用   | 无定时任务入口                           |

## Observability（3）

| 编号 | 官方条目                                                                 | 接入 | 建议     | 用途与取舍                               |
| ---- | ------------------------------------------------------------------------ | ---- | -------- | ---------------------------------------- |
| 072  | [Trace waterfall](https://www.assistant-ui.com/elements/trace-waterfall) | 独立 | 不采用   | 不展示内部调用瀑布                       |
| 073  | [Cost meter](https://www.assistant-ui.com/elements/cost-meter)           | 独立 | 保留现有 | 费用按正式报价和结算，不能用模型消耗估算 |
| 074  | [Quota banner](https://www.assistant-ui.com/elements/quota-banner)       | 独立 | 保留现有 | 现有积分与预算检查区分余额和项目限制     |

## Composer（11）

| 编号 | 官方条目                                                                        | 接入 | 建议     | 用途与取舍                                 |
| ---- | ------------------------------------------------------------------------------- | ---- | -------- | ------------------------------------------ |
| 075  | [Composer](https://www.assistant-ui.com/elements/composer)                      | 独立 | 替换     | 仅输入栏外框和通用操作，保留 Tiptap 与草稿 |
| 076  | [Slash commands](https://www.assistant-ui.com/elements/composer-slash-commands) | 独立 | 候选     | 技能快捷入口，不能注册额外命令             |
| 077  | [Mentions](https://www.assistant-ui.com/elements/composer-mentions)             | 独立 | 保留现有 | 保留引用位置、节点版本与画布选区           |
| 078  | [Attachments](https://www.assistant-ui.com/elements/composer-attachments)       | 独立 | 替换     | 普通附件条目外观，角色槽与引用顺序独立     |
| 079  | [Models](https://www.assistant-ui.com/elements/composer-model-picker)           | 独立 | 保留现有 | 模型选择涉及能力、权限、计价与可用性       |
| 080  | [Dictation](https://www.assistant-ui.com/elements/composer-voice)               | 独立 | 不采用   | 暂无语音听写                               |
| 081  | [Context](https://www.assistant-ui.com/elements/composer-context)               | 独立 | 不采用   | 不推测上下文用量                           |
| 082  | [Draft restore](https://www.assistant-ui.com/elements/draft-restore)            | 独立 | 候选     | 仅草稿恢复通知，保留保存冲突处理           |
| 083  | [Context breakdown](https://www.assistant-ui.com/elements/context-breakdown)    | 独立 | 不采用   | 无上下文占比数据                           |
| 084  | [Prompt library](https://www.assistant-ui.com/elements/prompt-library)          | 独立 | 保留现有 | 技能与示例按项目权限加载                   |
| 085  | [Command palette](https://www.assistant-ui.com/elements/command-palette)        | 独立 | 不采用   | 不加第二套快捷面板                         |

## Voice（2）

| 编号 | 官方条目                                                                           | 接入 | 建议   | 用途与取舍           |
| ---- | ---------------------------------------------------------------------------------- | ---- | ------ | -------------------- |
| 086  | [Voice conversation AUI](https://www.assistant-ui.com/elements/voice-conversation) | 独立 | 不采用 | 当前没有实时语音对话 |
| 087  | [Read aloud](https://www.assistant-ui.com/elements/read-aloud)                     | 独立 | 不采用 | 不新增朗读与消费     |

## Thread（12）

| 编号 | 官方条目                                                                            | 接入 | 建议     | 用途与取舍                                   |
| ---- | ----------------------------------------------------------------------------------- | ---- | -------- | -------------------------------------------- |
| 088  | [Chat panel](https://www.assistant-ui.com/elements/chat-panel)                      | 独立 | 替换     | 仅复用用户气泡，固定高度面板与静态输入不接入 |
| 089  | [Empty state](https://www.assistant-ui.com/elements/empty-state)                    | 独立 | 替换     | 通用对话空态，保留项目技能与首页示例         |
| 090  | [Scroll anchor](https://www.assistant-ui.com/elements/scroll-anchor)                | 独立 | 保留现有 | 独立示例定时追加消息，不能替代历史前插定位   |
| 091  | [Canvas](https://www.assistant-ui.com/elements/canvas-split)                        | 独立 | 保留现有 | 文档分屏不等于协作画布                       |
| 092  | [Connection state](https://www.assistant-ui.com/elements/connection-state)          | 独立 | 替换     | 连接中断及恢复提示，发送结果未知单独处理     |
| 093  | [Shared conversation](https://www.assistant-ui.com/elements/shared-conversation)    | 独立 | 不采用   | 不新增分享                                   |
| 094  | [Search in conversation](https://www.assistant-ui.com/elements/conversation-search) | 独立 | 不采用   | 不新增会话内搜索                             |
| 095  | [Thread search](https://www.assistant-ui.com/elements/thread-search)                | 独立 | 不采用   | 不新增跨会话搜索                             |
| 096  | [Launcher](https://www.assistant-ui.com/elements/launcher-bubble)                   | 独立 | 候选     | 启动按钮外观，保留选区和焦点归还             |
| 097  | [Settings](https://www.assistant-ui.com/elements/settings-panel)                    | 独立 | 保留现有 | 项目与模型设置已有业务归属                   |
| 098  | [Onboarding](https://www.assistant-ui.com/elements/onboarding)                      | 独立 | 不采用   | 不引入额外引导                               |
| 099  | [Mobile composer](https://www.assistant-ui.com/elements/mobile-composer)            | 独立 | 保留现有 | 普通输入不覆盖中文输入法和素材角色           |

## AUI connected（22）

| 编号 | 官方条目                                                                                       | 接入   | 建议     | 用途与取舍                             |
| ---- | ---------------------------------------------------------------------------------------------- | ------ | -------- | -------------------------------------- |
| 100  | [Thread AUI](https://www.assistant-ui.com/elements/thread)                                     | 运行时 | 不采用   | 完整线程依赖运行时，与现有会话状态重叠 |
| 101  | [Assistant modal AUI](https://www.assistant-ui.com/elements/assistant-modal)                   | 运行时 | 不采用   | 模态对话依赖完整线程                   |
| 102  | [Assistant sidebar AUI](https://www.assistant-ui.com/elements/assistant-sidebar)               | 运行时 | 不采用   | 侧栏依赖完整线程，不能替换画布窗口     |
| 103  | [Thread list AUI](https://www.assistant-ui.com/elements/thread-list)                           | 独立   | 候选     | 可用独立行列表，保留项目作用域和分页   |
| 104  | [Thread list sidebar AUI](https://www.assistant-ui.com/elements/thread-list-sidebar)           | 运行时 | 不采用   | 绑定运行时的会话侧栏                   |
| 105  | [Orb AUI](https://www.assistant-ui.com/elements/orb)                                           | 独立   | 不采用   | 无语音球                               |
| 106  | [Reasoning AUI](https://www.assistant-ui.com/elements/reasoning)                               | 独立   | 不采用   | 不展示内部推理                         |
| 107  | [Message timing AUI](https://www.assistant-ui.com/elements/message-timing)                     | 运行时 | 不采用   | 缺少运行时计时数据                     |
| 108  | [Conversation map AUI](https://www.assistant-ui.com/elements/conversation-map)                 | 独立   | 不采用   | 不新增消息缩略导航                     |
| 109  | [Context display AUI](https://www.assistant-ui.com/elements/context-display)                   | 独立   | 不采用   | 不显示缺少来源的使用量                 |
| 110  | [MCP config dialog AUI](https://www.assistant-ui.com/elements/mcp-config)                      | 运行时 | 不采用   | 不提供 MCP 连接配置                    |
| 111  | [Attachment AUI](https://www.assistant-ui.com/elements/attachment)                             | 运行时 | 不采用   | 运行时附件状态与现有上传重复           |
| 112  | [Follow-up suggestions AUI](https://www.assistant-ui.com/elements/follow-up-suggestions)       | 局部   | 候选     | 仅静态建议项，使用已有推荐来源         |
| 113  | [Tool fallback AUI](https://www.assistant-ui.com/elements/tool-fallback)                       | 运行时 | 不采用   | 未注册工具不展示原始调用               |
| 114  | [Tool group AUI](https://www.assistant-ui.com/elements/tool-group)                             | 运行时 | 不采用   | 不再按运行时分组工具                   |
| 115  | [Quote AUI](https://www.assistant-ui.com/elements/quote)                                       | 运行时 | 保留现有 | 引用内容沿用本轮证据与素材合同         |
| 116  | [Sources AUI](https://www.assistant-ui.com/elements/sources)                                   | 局部   | 候选     | 可公开来源卡，保留权限与定位           |
| 117  | [Image AUI](https://www.assistant-ui.com/elements/image)                                       | 独立   | 候选     | 独立单图预览，须验证来源限制及版本续期 |
| 118  | [File AUI](https://www.assistant-ui.com/elements/file)                                         | 独立   | 候选     | 普通文件展示，原件下载仍需授权         |
| 119  | [Model selector AUI](https://www.assistant-ui.com/elements/model-selector)                     | 独立   | 不采用   | 不引入第二套模型选择器                 |
| 120  | [Composer trigger popover AUI](https://www.assistant-ui.com/elements/composer-trigger-popover) | 运行时 | 不采用   | 触发器读取运行时编辑状态               |
| 121  | [Directive text AUI](https://www.assistant-ui.com/elements/directive-text)                     | 局部   | 不采用   | 不解析任意输出指令                     |

## Renderers（5）

| 编号 | 官方条目                                                                         | 接入   | 建议     | 用途与取舍                             |
| ---- | -------------------------------------------------------------------------------- | ------ | -------- | -------------------------------------- |
| 122  | [Markdown text AUI](https://www.assistant-ui.com/elements/markdown-text)         | 运行时 | 保留现有 | 依赖消息上下文，保留现有 Markdown 处理 |
| 123  | [Syntax highlighter](https://www.assistant-ui.com/elements/syntax-highlighter)   | 独立   | 不采用   | 无专门代码高亮需求                     |
| 124  | [Shiki highlighter AUI](https://www.assistant-ui.com/elements/shiki-highlighter) | 独立   | 不采用   | 避免重复引入代码高亮                   |
| 125  | [Mermaid diagram](https://www.assistant-ui.com/elements/mermaid-diagram)         | 独立   | 不采用   | 未开放任意图表源码渲染                 |
| 126  | [Generative UI](https://www.assistant-ui.com/elements/generative-ui)             | 局部   | 不采用   | 独立生成式 UI 库与 json-render 重复    |

## Primitives（3）

| 编号 | 官方条目                                                                         | 接入 | 建议     | 用途与取舍             |
| ---- | -------------------------------------------------------------------------------- | ---- | -------- | ---------------------- |
| 127  | [Tooltip icon button](https://www.assistant-ui.com/elements/tooltip-icon-button) | 独立 | 保留现有 | 已有图标按钮和 Tooltip |
| 128  | [Model logos](https://www.assistant-ui.com/elements/logos)                       | 独立 | 保留现有 | 模型标识沿用现有目录   |
| 129  | [Heat graph](https://www.assistant-ui.com/elements/heat-graph)                   | 独立 | 不采用   | 无热力图场景           |

## Generative（22）

以下示例使用上游的生成式界面体系。织光选用 json-render，保留这些页面作交互参考，不随示例安装第二套渲染库。

| 编号 | 官方条目                                                                                | 接入   | 建议 | 用途与取舍 |
| ---- | --------------------------------------------------------------------------------------- | ------ | ---- | ---------- |
| 130  | [Riverside Loft](https://www.assistant-ui.com/elements/generative-stays)                | 示例库 | 示例 | 住宿预订   |
| 131  | [Table reservation](https://www.assistant-ui.com/elements/generative-booking)           | 示例库 | 示例 | 订座表单   |
| 132  | [Order tracking](https://www.assistant-ui.com/elements/generative-order-status)         | 示例库 | 示例 | 订单追踪   |
| 133  | [Flight tracker](https://www.assistant-ui.com/elements/generative-flight-tracker)       | 示例库 | 示例 | 航班进度   |
| 134  | [Portfolio overview](https://www.assistant-ui.com/elements/generative-portfolio)        | 示例库 | 示例 | 持仓概览   |
| 135  | [Create event](https://www.assistant-ui.com/elements/generative-create-event)           | 示例库 | 示例 | 创建日程   |
| 136  | [View event](https://www.assistant-ui.com/elements/generative-view-event)               | 示例库 | 示例 | 日程摘要   |
| 137  | [Current weather](https://www.assistant-ui.com/elements/generative-weather-current)     | 示例库 | 示例 | 天气卡     |
| 138  | [Ride status](https://www.assistant-ui.com/elements/generative-ride-status)             | 示例库 | 示例 | 行程状态   |
| 139  | [Draft email](https://www.assistant-ui.com/elements/generative-draft-email)             | 示例库 | 示例 | 邮件草稿   |
| 140  | [Shopping cart](https://www.assistant-ui.com/elements/generative-cart)                  | 示例库 | 示例 | 购物车     |
| 141  | [Playlist](https://www.assistant-ui.com/elements/generative-playlist)                   | 示例库 | 示例 | 播放列表   |
| 142  | [Channel message](https://www.assistant-ui.com/elements/generative-channel-message)     | 示例库 | 示例 | 频道消息   |
| 143  | [Purchase receipt](https://www.assistant-ui.com/elements/generative-receipt)            | 示例库 | 示例 | 购物回执   |
| 144  | [Weekly active users](https://www.assistant-ui.com/elements/generative-chart-area)      | 示例库 | 示例 | 周活图     |
| 145  | [Player card](https://www.assistant-ui.com/elements/generative-player-card)             | 示例库 | 示例 | 球员卡     |
| 146  | [Conference session](https://www.assistant-ui.com/elements/generative-event-session)    | 示例库 | 示例 | 会议场次   |
| 147  | [Confirm dialog](https://www.assistant-ui.com/elements/generative-notify-confirm)       | 示例库 | 示例 | 通知确认   |
| 148  | [Response time](https://www.assistant-ui.com/elements/generative-chart-line)            | 示例库 | 示例 | 响应时间图 |
| 149  | [Create task](https://www.assistant-ui.com/elements/generative-create-task)             | 示例库 | 示例 | 新建任务   |
| 150  | [Software purchase](https://www.assistant-ui.com/elements/generative-software-purchase) | 示例库 | 示例 | 软件采购   |
| 151  | [Support tickets](https://www.assistant-ui.com/elements/generative-chart-bars)          | 示例库 | 示例 | 工单图     |
