# AI 供应商预设与 Vercel 接入调研

> 观察日期 2026-12-07 · 关联 [设计54](../design/54-Agent服务AI运行时网关与Prisma数据层设计.md) · 本地已部署，真实供应商调用待验收。

## 接入为什么需要手工配价格

Go 的 `admin_presets.go` 仅向具备快捷配置和视频估价的内置文生视频模型返回 quick_onboarding。管理端 `model-onboarding.tsx` 在没有可复用候选或快捷入口时先显示销售配置。直接放开 SQL 条件会让文本和图片进入依赖视频分辨率的流程。

建议将供应商账号和销售配置分开。管理员选择供应商、勾选模型预设、输入一次 API Key，保存一个账号和多条模型绑定。地址、协议、上游 ID、能力与参数来自服务端预设版本。自定义地址单列高级设置，变更地址时禁止沿用原密钥。重复保存复用账号，逐个模型返回结果。配置缺价或过期时允许保存为草稿，禁止自动上架。明确展示试调成本，按能力独立记录试调结论。

## SDK 与托管网关

Agent 已集成 AI SDK 7，ProviderFactoryService 创建模型，GatewayOrchestratorService 执行文本。Go 的 providerhttp 仍有图片直调路径。建议保留 Go 权限、定价和结算，在 Agent 复用受控 HTTP、超时和派发记录，按模型选择一种执行路径。上游状态不明时先对账，禁止自动换路重发。

| 预设                                                                                       | 文本                                          | 图片                                                            |
| ------------------------------------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------- |
| [OpenAI](https://ai-sdk.dev/providers/ai-sdk-providers/openai)                             | 明确选择 responses 或 chat，使用 generateText | generateImage 配合 provider.image，核对图片字节、用量和资产落库 |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/modalities/image-generation/ai-sdk) | 使用 Gateway 凭据和供应商前缀模型 ID          | 纯图片模型走 generateImage，多模态模型按文档提取文件            |
| [火山方舟](https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh)              | 兼容聊天接口，预设可指定模型或账号专属接入点  | Seedream 逐型号核对尺寸、组图、URL 或 Base64 返回               |
| [OpenRouter](https://openrouter.ai/docs/features/multimodal/image-generation)              | 兼容聊天接口，保留完整模型 ID                 | 按模型支持的 Image API 或 Chat Completions 分流，分别解析结果   |

供应商直连使用对应密钥。托管网关另设预设。按 [Vercel BYOK 文档](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)，自带密钥失败可能回退到网关额度。上线前验证凭据限制和账单归属，SDK 关闭重试不能单独保证网关不回退。

## 验证顺序

1. 本地 agent/tests/provider-sdk-contract.test.ts 覆盖三家聊天请求的地址、鉴权、模型、文本和用量，以及 OpenAI 图片请求和 Base64 解码。使用模拟响应，图片仅含文件头。未经过业务网关或验证真实模型可用性。
2. 先用一个 OpenAI 账号绑定文本和生图，分别验证一次短文本和一张图片。核对请求 ID、用量、实际扣费、资产可读性和重复提交。模拟无效密钥、限流、超时和缺价，检查密钥脱敏与结算。
3. 分别验证 Vercel 托管路由、方舟和 OpenRouter。逐项记录真实模型、实际路由和回执，避免将聊天成功视为生图可用。

## 2026-12-07 本地实施与验证

进一步核对发现，单型号快捷流程之外已有供应商账号批量绑定事务。管理端沿用该事务，把模型勾选从高级配置移到主表单。按量图片采用原单型号表单的 10 元单次授权上限，实际结算取原始用量。账号鉴权、目录匹配、绑定启用和真实生成应分开查看。关联 [账号接入需求](../requirement/04-AI平台接入与预设管理需求.md#src-ai-60) 与 [实施计划](../plan/10-AI平台接入与预设管理实施计划.md#account-delivery)。

- OpenAI 读取账号模型列表，方舟按[账号可见模型](https://console.volcengine.com/ark/region%3Acn-beijing/docs/models-api)匹配，OpenRouter 校验 Key 后按[用户过滤目录](https://openrouter.ai/openapi.json)匹配。火山语音握手只覆盖 seed-tts-2.0。目录结果不保证模型实际能够生成。
- 此轮验收时 Compose 使用 Agent 媒体网关。后续已移除网关切换开关，配置 Agent 地址即装配 gRPC 网关。对已派发的未知结果继续查询原单。
- 三家官方图片端点经 SDK 单次派发，回执分块传回 Go。超过 7 MiB 的内联请求在派发前保留原驱动。视频与语音复用同一 RPC，执行边界见下节。
- 隔离 PostgreSQL 使用仓库 schema 和种子，模拟型号授权后绑定 6 个图片、5 个视频、1 个语音预设。首轮管理端 51 项测试和 Agent 两组 20 项测试通过，Go 网关套件通过。375 像素浏览器夹具验证键盘勾选和跨分类选择。首轮未部署，未调用真实供应商。

## 视频和语音的本地验收

[Vercel 视频官方指南](https://vercel.com/docs/ai-gateway/getting-started/video) 与 [Seedance 支持公告](https://vercel.com/changelog/seedance-2.0-video-now-available-on-ai-gateway) 说明了托管路由。[语音官方指南](https://vercel.com/docs/ai-gateway/modalities/text-to-speech) 使用 generateSpeech。Glowloom 使用供应商直连凭据，按已安装 AI SDK 7 的 V4 模型接口适配厂商协议，不会把火山密钥发给托管网关。

| 能力                                                 | SDK 调用                                                           | 结算与恢复                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 方舟 Seedance、OpenRouter 视频、即梦数字人及动作模仿 | experimental_startVideo 提交，experimental_getVideoStatus 单次查询 | Go 保留原任务 ID、查询调度、交付地址校验与原始用量。仅使用目录实际发布的预设                                   |
| Seed TTS 2.0、Seed Audio 1.0                         | generateSpeech                                                     | 原始 SSE 终帧或 JSON 回执供 Go 校验字符数、原始时长和字幕。TTS 握手只证明对应资源，不能据此自动授权 Seed Audio |

SDK 关闭自动重试，单次派发只允许一次上游请求。跨进程查询不重新提交提示词。目录入口预选型号，可填写新密钥或复用账号。

本地 Compose 版本 `sdk-media-l90cao` 的前端、后端、Agent 均通过健康检查。52 项管理端测试、27 项 Agent 测试、隔离 PostgreSQL 网关套件通过。运行中 gRPC 拒绝未鉴权和非法路由，镜像内用模拟上游验证已编译控制器按 POST、GET、POST 执行视频提交、原单查询与语音合成。未登录的管理配置请求返回 401。后续已备份本地 data_center 并补齐 fact 与 source_fact 的五个字段，投影恢复。登录管理端后确认手动接入的 DeepSeek 两个型号已启用。OpenAI 文本和图片可同时勾选，无效测试 Key 被拒绝，未写入账号。隔离 PostgreSQL 配合模拟模型列表，验证一次 GET /v1/models 建立两条路由、共用一份凭据且无生成记录。实际 OpenAI 账号授权、真实生成和账单核对仍未验证。因本机代理返回保留地址，当前本地容器临时映射两个 API 域名到公网地址，地址变化时需刷新。
