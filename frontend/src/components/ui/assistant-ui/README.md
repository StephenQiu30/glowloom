# assistant-ui Elements

本目录使用 [assistant-ui Elements](https://www.assistant-ui.com/elements) 的 Standalone 注册表源码，遵循[上游仓库](https://github.com/assistant-ui/assistant-ui)的 [MIT 许可](LICENSE)。2026-12-21 导入。项目沿用已有的 React、Radix、shadcn/ui、Tailwind 和 Lucide。消息状态、鉴权、费用和写入由调用方提供。

## 已接入的部分

| 官方条目                                                  | 取用部分与适配                                                                                                                                                                     |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty state、Connection state、Error state、Loading state | 标题、建议、断线恢复、明确失败重试、等待。对话消息不确定是否受理时沿用业务查询和重试。                                                                                             |
| Composer、Attachments                                     | 共用同一份 Composer 注册表源文件。外框、附件、工具栏、操作和发送按钮按需导入。Tiptap 负责草稿、中文输入法与引用。暂存的附件支持 pending，未上报进度时不展示百分比。                |
| Chat panel、Quote reply                                   | 用户消息和助手回复使用 Chat Panel 消息槽，组合 shadcn Message 和 Bubble。引用预览复用 Quote Reply 的摘录区。MessageScroller 负责滚动，工作台负责历史分页和分镜版本。               |
| Message actions                                           | 取用回复操作和复制反馈。回复与代码块共用复制按钮，引用、重新生成及项目操作保留原来的可用条件。                                                                                     |
| Sources                                                   | 取用折叠列表。只接收当前回复已校验的 HTTPS 来源，不加载站外图标。                                                                                                                  |
| Markdown text                                             | MarkdownTextPrimitive 与剧本预览共用 [shadcn Typeset](https://ui.shadcn.com/docs/typeset) 排版和安全链接规则。表格使用 shadcn Table，交互分镜和表单通过 data-not-typeset 隔离。    |
| Model selector                                            | 取用 Standalone 的受控选择、搜索、列表和选项，复用项目的 Radix Popover、Command 和悬停逻辑。对话和直接生成使用弹出列表，媒体偏好内嵌同一列表。模型可用性、版本和参数由调用方提供。 |
| Context display                                           | 取用 Ring 和 formatTokenCount。圆环复用 shadcn Popover，悬停、点击或键盘打开同一提示。按本轮输入预算显示整数百分比与简写用量，保留估算和未知状态。                                 |
| Message queue                                             | 取用排队列表和撤回操作，复用 Collapsible。只展示已有排队事件，不重复展示运行中的消息。撤回确认后再移除。                                                                           |
| Elicitation form、Option list                             | 2026-12-27 引入可编辑表单和受控选项列表。模型生成字段，GenerativeUIRender 渲染已校验的组件，条件分支与选项上限由对话模块管理。确认仅放入草稿，不自动发送或批准生图。               |
| Artifact card                                             | 2026-12-27 引入作品卡。使用画布返回的标题与类型，定位和续写受实时版本、权限与可用动作限制。                                                                                        |
| Run activity、Task card                                   | 步骤按服务端顺序和状态展示，折叠使用 shadcn Trace。对话中已派发、受限且待核对的图片任务使用 waiting，提供原单查询和费用明细。                                                      |
| Approval card                                             | 单次批准与退回。生成前核对原稿、规格与额度。提交中锁定两种决定。保留反馈、编辑计划和取消入口。                                                                                     |
| Image gallery                                             | 使用 renderItem 将每张图的引用、下载等操作放回对应结果。打开灯箱不选中、不写入。                                                                                                   |
| Media player                                              | 同一份项目预览授权控制来源和续期。对话内的播放器由视口管理挂载与释放。                                                                                                             |

导入路径适配项目的 cn、Dialog 和 Collapsible。文案本地化，色彩采用 Neutral 语义令牌。仅保留以上使用的组合及直接依赖，未导入演示数据和独立对话运行时。上游没有项目字段的能力由业务目录组合，避免在本目录调用后端。

## 消息与任务卡

用户消息使用 Bubble，助手内容使用同宽的 ghost Bubble。资产任务作为独立的 MessageScrollerItem 保持挂载，展开时定位到卡片，收起后仍可查看原会话。任务卡不计入对话轮次，不写入聊天记录，也不因加载历史重新派发。

Task Card、Approval Card、Elicitation Form 与 Artifact Card 复用 shadcn Card。标题与状态放在头部，正文、分集选项和结果位于内容区，确认与退回操作放在可换行的页脚。Run Activity 用 Trace 折叠公开步骤，审批与恢复入口保留在步骤之外。业务层继续管理可用动作、重复提交保护与费用校验。

## 来源核对

下表为下载时注册表 JSON 原始字节的 SHA-256。更新时先下载到临时目录，核对来源和上游文件差异，再复查上表的适配。可在前端目录运行 `pnpm test --maxWorkers=3`、`pnpm lint`、`pnpm typecheck` 与 `pnpm build`。场景入口见 [对话浏览器样例](../../../../tests/browser/conversations.tsx) 和[多媒体与画布样例](../../../../tests/browser/conversation-surfaces.tsx)。

| 注册表文件                                                                             | SHA-256                                                            |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [elements-empty-state](https://r.assistant-ui.com/elements-empty-state.json)           | `597c3130780fb3c1b8a7c9b92a4153cfaf70e16ada257aba202ef6e019c0dd77` |
| [elements-connection-state](https://r.assistant-ui.com/elements-connection-state.json) | `047ff2152607dffa977cbeb4fed1f7c6db1481cea609b49650e51b1dfc87acb8` |
| [elements-error-state](https://r.assistant-ui.com/elements-error-state.json)           | `bb3bc8503196a122b31399cf878d13c8a4ac7dd0aeb5a9cd1bb477935a18e3bd` |
| [elements-loading-state](https://r.assistant-ui.com/elements-loading-state.json)       | `d31bb94d265bc3c2684671aff14c2b5b72d713258bc46a4c7b4f78e5c567091d` |
| [elements-composer](https://r.assistant-ui.com/elements-composer.json)                 | `9db237c18f919699e5f633233b89a8baadb5c7bb56abaa9ea2ccde7d97f0e989` |
| [elements-chat-panel](https://r.assistant-ui.com/elements-chat-panel.json)             | `58bb7e6b13fdcbd68c2da0eb6b79e92c9ee3885a92ee862dee6bd3eb0737f9d7` |
| [elements-quote-reply](https://r.assistant-ui.com/elements-quote-reply.json)           | `59696e670f871659e9ff05204c1995cfa3fbb9baa78555ef10794a0fd71631c6` |
| [elements-model-selector](https://r.assistant-ui.com/elements-model-selector.json)     | `608b4b12b831fef8941d480f53fe085e3c652bb92b75346909fca365c626b52c` |
| [elements-model-selection](https://r.assistant-ui.com/elements-model-selection.json)   | `5a45118e41734427187fa5826c9fe6babbeb9359b559c5b94c324ab1524e2c94` |
| [elements-tokens](https://r.assistant-ui.com/elements-tokens.json)                     | `7a5467559663db23868639e8320a5c9411c4ed545b08637e2252322ba2366712` |
| [elements-context-display](https://r.assistant-ui.com/elements-context-display.json)   | `fdf0db912cc18f173ff8427d10972b3dea20bc7afc39c0859f2da41901405189` |
| [elements-message-queue](https://r.assistant-ui.com/elements-message-queue.json)       | `7102f9901e312687c0a220a3c41fe5ed08e9c0c9a631f862d1c60cca6fefdf97` |
| [markdown-text](https://r.assistant-ui.com/markdown-text.json)                         | `48123fb32ebcc72c308eb3d66d50592f389745ddee95084839ee569fa308bd77` |
| [elements-elicitation-form](https://r.assistant-ui.com/elements-elicitation-form.json) | `490f6004d68d56bdd3cb5deec5b1dcaa8a6d0e8a55090a59dc8f31b22ea4b3d5` |
| [elements-option-list](https://r.assistant-ui.com/elements-option-list.json)           | `a25bb85d435b5d1ce4bbb23fe804d4b793eb58d3c2e0f420ca4f3538f88f37bd` |
| [elements-artifact-card](https://r.assistant-ui.com/elements-artifact-card.json)       | `9c8b67d1006f831fe35c8b0732c6336d2db0ddd91d95998c52ce36275ef4283b` |
| [elements-run-activity](https://r.assistant-ui.com/elements-run-activity.json)         | `26c5b7306ec53c1411a556599c800652ef10f75a5c2d4b08057ec126629a65ea` |
| [elements-task-card](https://r.assistant-ui.com/elements-task-card.json)               | `f0e94690680459de877a68aa6932446f69959c89bff1866e244d44e1863cd5cf` |
| [elements-approval-card](https://r.assistant-ui.com/elements-approval-card.json)       | `f74ce8c1131c7b72d31be7b5958271f201c9e3ef4ea2ad230f1aaddcb81b0f45` |
| [elements-image-gallery](https://r.assistant-ui.com/elements-image-gallery.json)       | `0bab1991088b168ed1428d3c403539806fa16f8f1d78d9d8a63c2c1efe093fda` |
| [elements-media-player](https://r.assistant-ui.com/elements-media-player.json)         | `d9d72642a90b9ac83f423d5f447a67ecffc7287dd1c712372a018196a47c5747` |
| [elements-surfaces](https://r.assistant-ui.com/elements-surfaces.json)                 | `4586a315c0c9687fce9e9df550bb28039e70c73f2dba14c97d34cb6fec06df6d` |
| [elements-receipt-focus](https://r.assistant-ui.com/elements-receipt-focus.json)       | `e872888ed866cc82118bf3da66aea6c7803ccf40f5755540466702f507c3ea70` |
| [elements-href](https://r.assistant-ui.com/elements-href.json)                         | `a64a24adf29c80fbda476f0a80fc28d864cd23e5e10648f7a12609c406a1570e` |
| [elements-range](https://r.assistant-ui.com/elements-range.json)                       | `a065de54e730fbbf75d5c64fbabfa22b97721d66551543809dca31f4a5b4430b` |
| [elements-sources](https://r.assistant-ui.com/elements-sources.json)                   | `2fdbdfa9f4f9b3db5ca9403afb0f8af747b7fbb4da102a94f235092829cbe144` |
| [elements-message-actions](https://r.assistant-ui.com/elements-message-actions.json)   | `c4c1e2def52f07aad99f20c59268dfba2decc1d00d610b9f2605c10ef5f935a9` |
