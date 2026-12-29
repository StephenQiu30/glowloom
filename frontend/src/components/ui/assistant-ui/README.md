# assistant-ui Elements

本目录使用 [assistant-ui Elements](https://www.assistant-ui.com/elements) 的 Standalone 注册表源码，遵循[上游仓库](https://github.com/assistant-ui/assistant-ui)的 [MIT 许可](LICENSE)。2026-12-21 导入。项目沿用已有的 React、Radix、shadcn/ui、Tailwind 和 Lucide。消息状态、鉴权、费用和写入由调用方提供。

## 已接入的部分

| 官方条目                                                  | 取用部分与适配                                                                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty state、Connection state、Error state、Loading state | 标题、建议、断线恢复、明确失败重试、等待。对话消息不确定是否受理时沿用业务查询和重试。                                                                               |
| Composer、Attachments                                     | 共用同一份 Composer 注册表源文件。外框、附件、工具栏、操作和发送按钮按需导入。Tiptap 负责草稿、中文输入法与引用。暂存的附件支持 pending，未上报进度时不展示百分比。  |
| Chat panel                                                | 仅使用 ChatPanelUserMessage。历史分页、滚动锚点、多段回复、引文和交付卡仍由工作台负责。                                                                              |
| Markdown text                                             | 2026-12-29 接入 MarkdownTextPrimitive 和 GFM。对话与画布共用 shadcn Table，分镜表保留原有交互。剧本预览复用同一套排版和链接规则。                                    |
| Elicitation form、Option list                             | 2026-12-27 引入可编辑表单和受控选项列表。模型生成字段，GenerativeUIRender 渲染已校验的组件，条件分支与选项上限由对话模块管理。确认仅放入草稿，不自动发送或批准生图。 |
| Artifact card                                             | 2026-12-27 引入作品卡。使用画布返回的标题与类型，定位和续写受实时版本、权限与可用动作限制。                                                                          |
| Run activity、Task card                                   | 步骤按服务端顺序和状态展示，折叠复用 shadcn Collapsible。对话中已派发、受限且待核对的图片任务使用 waiting，提供原单查询和费用明细。                                  |
| Approval card                                             | 单次批准与退回。生成前核对原稿、规格与额度。提交中锁定两种决定。保留反馈、编辑计划和取消入口。                                                                       |
| Image gallery                                             | 使用 renderItem 将每张图的引用、下载等操作放回对应结果。打开灯箱不选中、不写入。                                                                                     |
| Media player                                              | 同一份项目预览授权控制来源和续期。对话内的播放器由视口管理挂载与释放。                                                                                               |

导入路径适配项目的 cn、Dialog 和 Collapsible。文案本地化，色彩采用 Neutral 语义令牌。仅保留以上使用的组合及直接依赖，未导入演示数据和独立对话运行时。上游没有项目字段的能力由业务目录组合，避免在本目录调用后端。

## 来源核对

下表为下载时注册表 JSON 原始字节的 SHA-256。更新时先下载到临时目录，核对来源和上游文件差异，再复查上表的适配。可在前端目录运行 `pnpm test --maxWorkers=3`、`pnpm lint`、`pnpm typecheck` 与 `pnpm build`。场景入口见 [对话浏览器样例](../../../../tests/browser/conversations.tsx) 和[多媒体与画布样例](../../../../tests/browser/conversation-surfaces.tsx)。

| 注册表文件                                                                             | SHA-256                                                            |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [elements-empty-state](https://r.assistant-ui.com/elements-empty-state.json)           | `597c3130780fb3c1b8a7c9b92a4153cfaf70e16ada257aba202ef6e019c0dd77` |
| [elements-connection-state](https://r.assistant-ui.com/elements-connection-state.json) | `047ff2152607dffa977cbeb4fed1f7c6db1481cea609b49650e51b1dfc87acb8` |
| [elements-error-state](https://r.assistant-ui.com/elements-error-state.json)           | `bb3bc8503196a122b31399cf878d13c8a4ac7dd0aeb5a9cd1bb477935a18e3bd` |
| [elements-loading-state](https://r.assistant-ui.com/elements-loading-state.json)       | `d31bb94d265bc3c2684671aff14c2b5b72d713258bc46a4c7b4f78e5c567091d` |
| [elements-composer](https://r.assistant-ui.com/elements-composer.json)                 | `9db237c18f919699e5f633233b89a8baadb5c7bb56abaa9ea2ccde7d97f0e989` |
| [elements-chat-panel](https://r.assistant-ui.com/elements-chat-panel.json)             | `dccc5905e3b13b93628e7d7d47f686bcdc68a015a3fa7b40529f3a06cf3de287` |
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
