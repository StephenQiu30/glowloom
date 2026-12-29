# Magpie 与织光 AI 网关路由调研

> **观察日期**　2026-12-29，截图、桌面版版本号、固定开源快照与本地隔离实验。
>
> **研究对象**　Magpie v0.1.7217 的接入、选路、试算和回放，以及 Glowloom 的授权、号池、真实出口和管理读数。
>
> **关联文档**　[需求](../requirement/02-独立AI网关与统一路由需求.md) · [主设计](../design/02-独立AI网关与号池调度架构设计.md) · [产品验收](../prd/02-独立AI网关与路由控制台.md) · [实施与复验](../plan/02-独立AI网关迁移与验收计划.md) · [历史市场对照](../../../archive/legacy-ai-gateway/research/06-模型号池与多供应商路由调研.md)
>
> **适用边界**　历史对照保留原版本。本篇研究同一次请求从选路到结算的可追溯性。实验采用合成请求与本地上游，不能说明真实账号余额、生产分布或线上可靠性。

**织光面向下游提供统一的模型 API 中转服务。** 业务使用方只接入织光，网关管理流量、上游健康、转发、响应与故障恢复。即使只接厂商直连，服务也应该完整工作。外部中转仅占一种可选上游。Magpie 适合参考选路解释、试算和回放，服务运行还需单独核对准入、限流、并发、熔断与降级。

先查[Go 与 NestJS 选型和双进程复验](#gw-reuse-evidence)。本次补充的[运行治理调研与六项实验](#gw-operations-evidence)区分实例、服务、调用方和上游。先看[无第三方中转的主流程](/design/ai-gateway/guide.html)和[诊断图](/design/ai-gateway/diagnostics.html)。以下 01 至 06 节保留第一轮定位实验，主要回答凭据、转发与回执问题。

## 01　最影响决策的四个发现

| 问题 | 证据 | 对 Glowloom 的影响 |
|---|---|---|
| 用户请求到底去了哪里 | Magpie 将候选顺序、实际尝试、客户端结果分开。Glowloom 目前把尝试过的渠道汇总成“命中渠道”。 | 主列显示最终应答方或最后已知去向，详情保留原因和每次尝试。结算独立展示。 |
| 号池现在是否真的会换 Key | 基线隔离实验中，主 Key 返回 429，候选查询发生 SQL 语法错误，备用 Key 收到 0 次请求。 | 先让候选加载错误可见，补完整的 Go → Pi → 数据库回归。 |
| 只修查询能否上线 | 临时对照中 4 个请求均获回答，发生重试的 1 笔待对账。后台 4 笔凭据均与实际成功 Key 不符。 | 先定义业务授权、技术尝试和凭据快照的关系。不可放松回执校验来换取绿色状态。 |
| 是否按剩余资源分配 | 两个不同供应商各有充足资源，配置权重 4∶1，现有选择器在 1,000 次串行申请中各选 500 次。 | 在同优先级、同交付合同内按独立配额组的可用容量分流。新增 Key 不应自动增加总容量。 |

**调研范围。** 核对两张截图和本机应用版本，分析 [Magpie v0.1.7217](https://github.com/yetone/magpie/tree/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf) 与 [12 月 29 日主线快照](https://github.com/yetone/magpie/tree/723028d8511896e9c06d58e97c11417394d60c4a)，对照 [Glowloom 基线 b0173bd2](https://github.com/StephenQiu30/glowloom/tree/b0173bd2afb6defdac178b5c4bb95fd043ecb73d) 及当时的未提交 Agent 变更。Magpie 的该标签采用 [MIT 许可](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/LICENSE#L1-L9)。主要源码链接已固定到相应快照。第 02 至 04 节为源码与截图核对，第 05 节为隔离实验。第 06 节对照相关合同。没有读取 Magpie 本机密钥、历史请求或业务数据，没有接入生产或调用真实模型。结果不代表线上流量和故障比例。

<a id="gw-experience"></a>

## 02　Magpie 的体验设计

### 先看请求，再追问选择过程

截图中的路由页处在实时空状态。左侧已有调用方和本机网关，右侧等待上游出现。顶部摘要解释实时统计的时间范围，历史日期仍有数量。这样，刚启动时的零请求与有历史记录可以同时成立。供应商入口负责配置，路由页负责解释，路由组负责编排行为。路由界面作为插件加载，关掉界面不影响网关继续调度。[路由插件](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/plugins/routing/routing.go#L1-L22) [历史日期](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/plugins/routing/client.js#L5975-L6000)

有流量时，用户最关心的是哪次错误影响到了自己。在官方浏览器样例里，前一个账号两次响应 502，后一个成功。路由详情逐步交代请求模型、排序依据、失败与后续动作，最后告诉管理员调用者只收到一次正常回复。另一组样例在等待重试期间取消，过程到取消为止。还有专门的文案说明为什么某个成员被略过。**落选的候选不计入尝试。一次上游失败后，调用方仍可能正常收到回答。** [改道样例](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/tests/routing-went-on.test.cjs#L1-L17) [取消样例](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/tests/routing-agent-gone.test.cjs#L1-L16) [步骤渲染](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/plugins/routing/client.js#L5380-L5420)

管理者可以回放同一请求，按日期看历史，在有权限的详情里检查时间、计划窗口和账号状态。回放只读取已有记录，不会重发模型请求。复制到 Glowloom 时，默认只给出必要的身份别名、模型、耗时和原因码。提示词、正文、素材及原始异常不进入运营事件。[回放](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/plugins/routing/client.js#L8064-L8100) [配额窗口](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/tests/routing-plan-windows.test.cjs#L1-L18)

### 供应商入口解决的是接入问题

截图的“添加供应商”将已接入列表与可选目录分开。搜索、自定义地址、导入是三条路径，订阅、插件、厂商 API、中转和本地服务按接入方式归类。一个中转可提供多个厂商的模型。目录里的品牌、实际连接的地址、可用的凭据以及能用的模型是不同对象。[接入目录](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/app.js#L7312-L7474) [使用说明](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/README.zh-CN.md#L165-L188)

| 操作 | Magpie 落点 | Glowloom 建议 |
|---|---|---|
| 接入 | 先选预设或自定义服务，再填写账号或密钥 | 入口聚焦厂商直连、API 中转、自托管。首屏只要求预设或地址、凭据、选模型。将高级网络参数折叠。 |
| 选模型 | 支持每把 Key 单独发现可用模型，再在选路时匹配 | 模型目录显示“哪些凭据可用”，发现失败标为未知或沿用带时间戳的旧结果，不能据此批量下架。 |
| 管账号 | 可用状态、停用期限、协议、权重、限额和余额分别维护 | 凭据挂在渠道下，明确是否共享额度、独立限额、排空、轮换、最近验证和冷却原因。 |
| 配路由 | 组内可组合供应商、模型和嵌套成员，草稿能预览 | 第一阶段只允许同一逻辑模型下满足能力、版本、费率和合规约束的备选。跨模型降级需明确授权。 |

接入目录可借鉴其低操作成本。个人订阅登录、插件代登、赞助位和下载本机凭据不纳入本方案。号池仅纳入有明确服务端使用授权的账号、项目和 API 凭据。第三方中转如果不披露下游，不推测最终厂商。[密钥与展示信息](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/provider/keys.go#L26-L145) [逐 Key 发现](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/provider/models.go#L1830-L1884) [凭据匹配](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/provider/route_accounts.go#L136-L183)

<a id="gw-magpie"></a>

## 03　Magpie 的实现链路

### 请求如何到达上游

1. **定位请求。** 客户端访问统一入口，通过模型名、供应商前缀或路由组表达意图。入口接受多种 API 形态。网关保留请求原名，在调用具体上游时才选择适配协议和发出的模型名。桌面版默认本机端口 3425，另有面向无桌面环境的运行方式。[项目定位](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/README.zh-CN.md#L39-L55) [请求原名](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/trace.go#L90-L118)
2. **展开候选。** 普通路由展开供应商的账号或 Key，路由组展开成员及子组。检查启停、服务模型、协议、指定账号和暂不可用状态。部分对象单独保留为未列出、限制使用或略过的条目，供解释和后续处理。计划里的名次不能证明已发送。[逐 Key 展开](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/fallback.go#L384-L430) [组成员编排](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/fallback.go#L830-L882) [可用性](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/provider/route_accounts.go#L67-L171)
3. **构造排序输入。** 把不同供应商的信息转为 `Seat`。字段包括已用比例、重置时间序列、是否已知、何时失效、可比较余额的单位、近期用量、权重、速度和价格。按模型选适用的额度窗口，保留未知状态。排序策略返回候选下标序列，供应商适配器负责采集事实。[排序契约](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/routes.go#L22-L140) [额度窗口](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/provider/routing.go#L481-L549) [组装与排序](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/routing.go#L4205-L4372)
4. **调整和获取资源。** 手动设置、临时暂停、会话亲和和候选健康状态都可能影响实际首选。亲和可保留对话缓存，额度或可用性变化时让位。执行时再次处理并发和请求速率，可能等待或改走其他候选。这里的主要实现服务于单个网关进程，不能直接作为多副本全局配额证明。[亲和](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/affinity.go#L3-L30) [并发](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/concurrency.go#L263-L303) [出站限速](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/rpm.go#L233-L294)
5. **记录尝试和反馈。** 实际发送、首个内容、上游返回、异常分类、冷却以及客户端实际收到的结果构成一条时间线。状态码只是一种信号，服务端还检查响应头、错误体和供应商特性。视频等异步任务在部分适配中保留首次提交对应的路由，后续查询依此定位。[尝试](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/gateway.go#L6037-L6065) [冷却判定](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/routing.go#L2318-L2364) [视频任务查询](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/video.go#L1421-L1460)

### 默认策略与资源优先的差异

Smart 的目标之一是避免额度白白过期。该版本通常把已用比例按 90% 和 98% 分档。仍有余量时先看有效的大窗口何时重置，按小时比较，再看更小的窗口、余额失效时间和可比余额。低余量档倾向已用更少的对象。模型专项窗口、仅周额度偏低、试用、优先项和需要通过首次请求学习额度等情况都有例外。不同供应商的积分不能直接比大小。[分档与余额](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/strategies.go#L14-L116) [Smart](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/strategies.go#L132-L211) [阈值](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/provider/codex_switch.go#L184-L196)

为验证策略，固定两个始终健康、无亲和的候选，A 已用 10%，48 小时后重置，权重 4。B 已用 50%，2 小时后重置，权重 1。两者可比余额为 900 和 500，Pace 分别用剩余百分比除以剩余小时。调用该标签原始 `routes.Apply`，每个策略独立运行 1,000 次，仅统计首位。

| 策略 | A / B 首位次数 | 如何理解 |
|---|---:|---|
| Smart | 0 / 1,000 | B 的剩余额度更早重置。 |
| LeastUsed | 1,000 / 0 | A 的已用比例更低。此例用量始终固定。 |
| Pace | 0 / 1,000 | B 每小时需用掉更多额度才不会浪费。 |
| Weighted | 800 / 200 | 平滑加权轮询，使用给定的相对权重。 |
| Rotate | 500 / 500 | 轮流排在首位。 |

这是静态排序对照。真实调用会改变可用量和亲和关系。LeastUsed 会区分未读到用量和明确零用量，Pace 对相近值分档。Fastest 则结合近期首 Token 时间和输出速度，按参考回答长度估计完成时间，给没有测量值的候选有限机会。每种策略都在优化不同的目标。[LeastUsed](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/strategies.go#L419-L463) [Pace](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/strategies.go#L528-L590) [加权轮询](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/round.go#L35-L78) [速度排序](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/fastest.go#L9-L61)

**有价值的细节是无副作用试算。** 编辑器防抖提交未保存的草稿至 `POST /api/groups/plan`，服务端复用组规划函数并以预览方式读取调度状态。返回候选、落选项及依赖条件。手动、插件和按上下文大小决策的规则可以注明条件不足。默认预览采用 Chat 场景，并不具备某一真实请求的全部上下文。[编辑器](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/plugins/routing/client.js#L11315-L11379) [接口](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/group_draft.go#L171-L189) [规划器](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/group_plan.go#L12-L108) [游标测试](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/peek_test.go#L1-L45)

### 为什么可以实时解释和回放

| 层次 | 实现细节 | 可借鉴的设计 |
|---|---|---|
| 完整轨迹 | `Route` 下分 `Order`、`Left`、`Tries`。分别保留请求模型、发出模型、回包声称的应答模型、时延与最终结果。[请求](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/trace.go#L49-L118) [排序信息](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/trace.go#L366-L442) [尝试](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/trace.go#L606-L661) | 把当时的选择依据立即记下。事后拿当前配置重新推断会给出错误解释。 |
| 桌面实时页 | `GET /api/gateway/trace?after=…&wait=1` 增量长轮询，服务端等待约 25 秒。按 ID 更新现有行，隐藏时暂停，处理进程切换和序列重置。[页面订阅](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/plugins/routing/client.js#L8439-L8527) [长轮询](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/trace.go#L682-L705) | 重连、去重、暂停查看和返回实时优先，具体传输协议可替换。 |
| 对外事件 | 另有 `/v1/magpie/route-events/snapshot` 加 SSE 流，保留 512 个变更，心跳 15 秒。暴露字段精简，过期游标要求重新取快照。[事件结构](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/route_events.go#L33-L115) [流与恢复](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/route_events.go#L245-L330) | 给运营列表的事件应少于受权详情。模型内容流与运营事件流彼此分开。 |
| 历史 | 最近轨迹以 60 条为内存保留基准。启用历史后按天写 JSONL，压缩并清理。默认 30 天并有大小限制，单日读取最多最近 2,000 条。[内存](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/trace.go#L28-L35) [保留上限](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/history.go#L34-L51) [归档](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/history.go#L168-L202) | 多副本用统一持久读模型与游标分页，避免把单机内存或文件当作审计依据。 |

桌面统计在请求结束时累加。中途有冷却结果且仍有下一次尝试才增加一次改道，错误剔除客户端取消。精简事件的 `fallback` 则只看尝试数是否大于 1。一次请求可能有多次改道，同一账号重试也可能在事件里显示为 fallback。Glowloom 最好把重试、换 Key、跨渠道、改道成功请求数分别计量。[桌面计数](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/trace.go#L1144-L1178) [事件标记](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gateway/route_events.go#L79-L103)

**版本边界。** 本机版本号与所用标签一致，不代表本机二进制经过逐字节比对。主线仍有同类轨迹读取逻辑，过期优先策略的 `Expires` 已调整为使用实际会损失额度的窗口和余额失效时间。本文实验固定使用所核对的标签。[主线轨迹](https://github.com/yetone/magpie/blob/723028d8511896e9c06d58e97c11417394d60c4a/internal/gui/assets/plugins/routing/client.js#L8766-L8797) [标签](https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/routes/strategies.go#L732-L753) [主线](https://github.com/yetone/magpie/blob/723028d8511896e9c06d58e97c11417394d60c4a/internal/routes/strategies.go#L732-L747)

<a id="gw-current"></a>

## 04　Glowloom 当前链路与缺口

[在 Archify 中查看现有调用路径](/design/ai-gateway/current.html) · [源码基线 16adf54a2](https://github.com/StephenQiu30/glowloom/tree/16adf54a21e6e5ea1b44427b7fdb1ccc736873ee)

入库时对比了两个提交。新增提交涉及上下文与用量展示，实验证据中记录的远程客户端、Pi 适配、用量归一和文本夹具四个文件与该提交逐个匹配。涉及候选 SQL、授权 ID、兼容视图的 Go 和 DDL 文件无变更。下文保留实验原版本链接，入库复核没有重跑整组实验。

### 独立运行已经有基础

- **进程。** `GatewayAppModule` 独立装配传输、网关和可选 Prisma，`GLOWLOOM_AGENT_ROLE=gateway` 可单独启动。默认配置示例为 `all`，Compose 里 Go 仍指向 Agent。`agent` 角色未配远程地址时仍会装本地网关模块，Go 也有回退到 Agent 地址和令牌的配置。仅改角色不能证明只有一个出口。[独立模块](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/gateway-app.module.ts#L30-L50) [进程选择](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/main.ts#L378-L390) [模块选择](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/app.module.ts#L46-L68) [地址回退](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/platform/config/config.go#L209-L226) [默认部署](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/docker-compose.yml#L35-L158) [示例](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/.env.example#L113-L119)
- **运行依赖。** 独立入口允许缺少数据库、Redis 或业务回调配置。就绪检查在未配数据库时可返回成功，已配时主要验证数据库。技术派发记录、共享限额以及未确认回执恢复还需要各自依赖。需要增加“本实例可承担哪些流量”的检查。[启动与就绪](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/main.ts#L122-L185) [独立配置](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/config/agent.config.ts#L242-L282) [依赖装配](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/gateway.module.ts#L1-L88)
- **职责。** Go 已管理发布、预占、价格和钱包。NestJS 网关有文本、流式、向量、媒体、任务查询、结算确认以及估算等内部能力。Agent 侧也有远程客户端，现有测试覆盖了会话摘要走远程且不暴露本地网关路由。[远程摘要测试](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/tests/remote-gateway-client.test.ts#L227-L259) 可共享代码和镜像、独立运行与扩缩容，暂时没有拆仓或重写协议适配器的必要。[Go 装配](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/ai_gateway.go#L40-L94) [网关接口](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/transport/http/ai-gateway.controller.ts#L223-L596) [远程客户端](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/remote-gateway.client.ts#L150-L219)

运行接口以代码为准。[HTTP 网关](../../../../agent/src/modules/transport/http/ai-gateway.controller.ts)处理生成及流式响应，[业务桥](../../../../agent/src/modules/gateway/gateway-business-bridge.factory.ts)经 [Go 控制入口](../../../../backend/internal/agent/adapter/http/business_gateway.go)申请派发方案和报告结算。[当前依赖](../../../../agent/package.json)含 Pi AI 1.10.0。旧文中的 gRPC 图与协议选型不能直接当作当前接线清单。API 版本迁移见[主设计](../design/02-独立AI网关与号池调度架构设计.md#gw-wire)。

### 哪些请求还要纳入统一出口

下表是调用点盘点。“已委托”表示找到委托实现，不能替代已部署环境的出站流量核验。

| 来源 | 基线能确认的路径 | 独立后的要求 |
|---|---|---|
| 外部 SDK | Go 在 `/api/ai` 下提供 models、chat/completions、responses、messages 等。文本通过客户端委托网关，已发布时上游选择受到原授权限制。[SDK 路由](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/adapter/http/handler.go#L101-L111) [适配](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/agent_gateway_provider.go#L75-L129) | 保留外部 API 与鉴权。记录 grant 别名、调用应用、委托人及实际执行方，模型列表本地读取不算模型调用。 |
| Pi、子 Agent、摘要等内部文本 | Agent 编排请求，Go 核实运行、项目、模型和预算，返回批准的主线路，具备附加同线路凭据的代码。网关可内嵌或远程。[业务授权](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/agent_dispatch_control.go#L90-L164) [接线](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/main.ts#L436-L461) | 给各用途标注 purpose 和父调用 ID。逐点验证子任务、压缩和后台作业，禁止远程不可用时自行直连。 |
| 图片、视频、音频等媒体 | Go 运行时注入媒体网关后委托执行。仍存在未注入时的原生路径。所查媒体路径一次绑定一个候选，不能据文本号池测试推断媒体可跨渠道改道。[运行时](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/runtime.go#L137-L162) [委托](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/adapter/provider/media.go#L136-L202) [媒体租约](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/media-dispatch.service.ts#L275-L296) | 创建、轮询、取消、按供应商取结果都走网关。受理之后锁原服务、账户和任务 ID。对象存储交付与普通文件下载仍由业务服务负责。 |
| 向量 | 内部有计费嵌入路径。当前公共 `/api/ai/embeddings` 缺授权返回 401，有效授权走保留的 503 分支。[内部向量](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/embedding.go#L29-L56) [公共入口](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/gateway/ingress/http.go#L573-L598) | 内部统一派发，保留外部开放边界。向量维度、归一化和索引兼容性属于路由硬条件。 |
| 接入、发现与探测 | Go 仍能直接发现模型。管理探测有远程与本地路径。部分网关 smoke 会实际发生成或向量 POST，普通列表查询无法证明生成成功。[发现模型](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/gateway/ingress/http.go#L270-L300) [探测](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/gateway/ingress/http_gateway_admin.go#L416-L531) [真实调用分支](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/pi-catalog.service.ts#L142-L222) | 将发现、额度读取、连通性和真实生成分成独立操作。最后一项单独确认模型、次数和费用，禁用定时付费探测。 |
| 账单与后台恢复 | 图片费用恢复有 Go 直发供应商 GET 的路径。该请求不生成内容，仍依赖供应商凭据。[恢复任务](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/worker.go#L149-L168) [费用查询](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/adapter/provider/image_billing.go#L24-L62) | 走网关的只读查询操作，关联原请求和供应商 ID。单独计数，不重复预占或采购。 |

外部托管工具自行访问的模型无法靠 Glowloom 应用日志证明。平台维护的工具、插件和评估作业应列入出站清单。第三方封闭服务只能标明直接连接点和它返回的可核实证据。管理请求、只读供应商 API、模型推理和文件传输应分别计量。

### 调度权分布在两处

Go 的已发布合同先绑定一条线路和一次业务尝试。另一些路径会按优先级选取记录并检查配额。Pi 计划要求恰有一个主候选，随后才从目录补充 Key。实际条件是 `cand.Route.ID == primaryRoute.ID`，开头注释提及的备用线路未进入这条扩展路径。主候选权重固定为 100，新增项取线路权重乘凭据权重，均沿用主供应商和采购版本。传输字段中的 `channel_id` 在该路径填入的是线路 ID，不能拿它直接汇总真实渠道。[业务准入](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/adapter/postgres/store_admission.go#L203-L302) [主候选](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/agent_dispatch_control.go#L257-L286) [扩展约束](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/agent_dispatch_control.go#L309-L385)

NestJS 先按 priority 数值升序，再按 provider 轮询，再对同 provider 下的 Key 做等权或平滑加权轮询。游标保存在进程内。Redis 用配额组、凭据或渠道标识保护并发租约和滚动 RPM，发布场景要求共享配额。当前 `selectChannel` 在不获取租约的分支也会推进游标，不能原样用来做后台试算。并发和 RPM 是准入条件，未形成对各供应商当前剩余 TPM、余额和并发的综合分配。[排序与游标](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/route-selector.service.ts#L124-L265) [冷却和准入](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/route-selector.service.ts#L308-L414) [共享配额要求](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/gateway-candidates.adapter.ts#L80-L103)

文本路径受尝试上限、发送证据、是否已有输出和剩余时间约束。现有分类器对首个内容前的 429 与普通 500、503 有不同处理，当前文本最多尝试两次。知识库 AC-AIGW-03 中“主 Key 429 后换 Key、主渠道全 500 后切备”仍需增加是否受理、共享配额范围和采购授权等前提。[错误分类](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/gateway-failure.adapter.ts#L143-L205) [文本派发](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/gateway-orchestrator.service.ts#L130-L170) [已写入的验收目标](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/workspace/content/01-AI%E7%BD%91%E5%85%B3/prd/01-PiNative%E8%87%AA%E7%A0%94AI%E7%BD%91%E5%85%B3%E4%B8%8E%E5%8A%A8%E6%80%81%E8%AE%A1%E8%B4%B9.md#L28-L32)

### 发布外键为什么影响换号

[发布 DDL](../../../../backend/db/schema/36-text-releases.sql)第 161 至 192 行用复合外键将已发布尝试的发布 ID、线路、凭据和配额组绑定到同一条发布记录。发布还绑定验证和采购版本。将第二个实际凭据直接写到原发布下会违反约束，将发布 ID 清空又会触发保护。[业务 DDL](../../../../backend/db/schema/28-ai.sql)第 142 至 153、306 至 330 行限制每请求尝试序号为 1 或 2，禁止事后改尝试身份和已关闭预占。旧表 ai.gateway_attempt 允许的序号上限不同，不能用作新单重试预算。

[业务准入](../../../../backend/internal/execution/gateway/adapter/postgres/store_admission.go)在同一事务插入首尝试，备用分支排除已发布与接入校验请求。[技术表](../../../../backend/db/schema/18-agent-runtime.sql)按派发 ID 和尝试序号唯一，待报状态还校验冻结 ID。可见，仅扩大候选 SQL 或放松回执校验都不能解决问题。必须在发送前就能证明该发布批准了本次真实凭据，并把销售合同与每次采购证据关联。见[发布成员迁移](../design/02-独立AI网关与号池调度架构设计.md#gw-members)。

### 现有页面的读数为什么不够

现有的[渠道编辑](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/frontend/src/components/ai-service/channel-editor-dialog.tsx)、[凭据管理](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/frontend/src/components/ai-service/credential-manager-dialog.tsx)和[线路表单](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/frontend/src/components/ai-service/model-routes-sheet.tsx)可逐步迁到共享页面。

现有管理界面有供应商、模型与请求记录，支持渠道编辑、凭据管理和线路配置，适合复用。请求列表可查 ID、模型和状态，摘要查询只有模型与状态，结果集未必一致。后台按时间取最近 100 条，“命中渠道”是尝试渠道的去重集合。详情可见尝试及模型，缺少完整的排序与淘汰依据。[导航](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/frontend/src/components/ai-service/ai-service-admin.tsx#L12-L54) [筛选](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/frontend/src/components/ai-service/unified-gateway-console.tsx#L204-L247) [列表](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/frontend/src/components/ai-service/unified-gateway-console.tsx#L705-L783) [列表 SQL](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/gateway/catalog/store.go#L1442-L1515)

兼容视图合并旧表和带 release 的业务记录，后者只取关联的业务尝试。该分支首 Token 耗时固定填 0，缺应答模型时回退到配置名，凭据取业务尝试。另一份技术记录才有派发身份、凭据版本和最终尝试。现有汇总将 settled 计成功，把 failed、released、unknown 计失败，售价用扣除积分乘常量。不能用这组数直接代表用户成功率、平均首字耗时或已核对毛利。[历史视图](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/db/schema/36-text-releases.sql#L240-L277) [技术记录](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/db/schema/18-agent-runtime.sql#L195-L245) [汇总口径](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/gateway/catalog/billing_config.go#L185-L207)

<a id="gw-experiments"></a>

## 05　隔离实验与问题定位

### 实验 A　同样的 4∶1，为什么分流不同

实际运行基线的 `RouteSelectorService.acquireRoute`，本机新建空 Redis，两个候选同优先级、独立配额组、并发上限 40 和 10、权重 4 和 1，RPM 分别设为 5,000。串行申请并立即释放租约，保持两个候选始终可用。没有调用模型。

| 唯一变化 | 1,000 次选择 A / B | 结论 |
|---|---:|---|
| providerId 不同 | 500 / 500 | 先轮换供应商。另一个供应商有更多空闲资源也不会自动增加其占比。 |
| providerId 相同 | 800 / 200 | 同一供应商内的静态权重生效。 |

再固定两个候选的总并发上限为 40 和 10，用独立实例预先占住 A 的租约，B 始终空闲。每行每种关系各运行 1,000 次。以下 8 组另起空 Redis 运行，前一项为 A 的选择次数，后一项为 B。

| 权重 A∶B | 空闲槽位 A∶B | 不同供应商 | 同一供应商 |
|---|---|---:|---:|
| 1∶1 | 40∶10 | 500 / 500 | 500 / 500 |
| 4∶1 | 40∶10 | 500 / 500 | 800 / 200 |
| 4∶1 | 1∶10 | 500 / 500 | 800 / 200 |
| 4∶1 | 0∶10 | 0 / 1,000 | 0 / 1,000 |

**A 剩一个槽位时，分配比例与全空时相同。** A 的租约占满后才全部交给 B。说明现有实现能限制并发，空闲槽位数没有自动变成动态权重。这是合成租约实验，不能推导真实供应商吞吐量。

另用两个选择器实例并发申请同组 400 次，在全部返回前不释放，最大可持有租约为 4，实际拿到 4 个。一个选择器对同组记录 429 后，另一个实例会跳过该组的两把 Key。无租约选择一次后下一次真实申请发生变化，验证了试算需要另外的只读模式。

### 实验 B　让一把 Key 失败，追踪业务与技术记录

按现有 `TestPiReleaseCrossProcess` 构造已发布文本模型、预算和本机 HTTP 桩。原测试的 Runtime 未注入 Channels，本实验显式注入与实际装配一致的目录存储，给同一已批准线路添加第二把有效 Key，配额组独立。主 Key 固定返回模拟 429，备用 Key 返回符合原测试要求的本地答案。脚本连续发起普通、流式和两段工具调用共 4 个逻辑请求，首个失败时会提前终止。[上游测试基础](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/tests/aigateway/text_release_cross_test.go#L232-L289) [本地转发及丢回执注入](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/tests/fixtures/text-release-agent.mjs#L40-L95)

| 运行条件 | 上游收到主 / 备 | 技术与结算结果 |
|---|---:|---|
| 基线业务代码，隔离处理夹具导入 | 1 / 0 | 候选加载报 `SQLSTATE 42601`，只尝试主 Key，首个请求失败。 |
| 当时工作区 Agent 源码与已更新的夹具，原 Go 查询 | 1 / 0 | 同样的 SQL 错误与失败。可排除旧导入导致号池失败。 |
| 临时改写候选查询，保留原有回执丢失注入 | 1 / 4 | 候选 2 个，4 个请求均获回答，5 次技术尝试。3 笔结清，发生换 Key 的 1 笔待对账。 |
| 同上，移除丢回执注入 | 1 / 4 | 仍是 3 笔结清、1 笔待对账。4 行业务历史的凭据均与技术成功凭据不符。 |
| 同上，增加备用 Key 权重，使其首次即选中 | 0 / 4 | 4 笔都结清。业务历史仍有 4 笔凭据不符。由此区分了“重试身份不匹配”和“显示了批准 Key”两个问题。 |

**第一处，候选被静默丢弃。** 基线查询把 PostgreSQL JSONB 的问号运算符与 GORM 占位符放在同一个条件中，产生了不合法的实际 SQL。`appendUnifiedPoolCandidates` 遇错或空集都直接返回原列表。仅在临时副本把该条件换成 `jsonb_exists` 等价形式就取回 2 个候选。正式修复还需验证旧模型别名、无匹配及数据权限等情况，查询失败不能被当作“只有一个 Key”。[候选查询](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/gateway/catalog/store.go#L1241-L1258) [降回主候选](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/agent_dispatch_control.go#L321-L341)

**第二处，尝试身份有两套。** 第一次技术尝试使用 Go 授权 ID，重试时产生新的技术 ID。Go 会接受同线路下的兄弟凭据，但文本回执和用量证据仍校验原先授权的尝试 ID。第二次技术成功无法按原身份结清，进入待对账。应继续拒绝身份不一致的回执。建议让每次可计费尝试具有事前授权和可验证的父请求关系。[准备尝试](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/agent/src/modules/gateway/gateway-orchestrator.service.ts#L1031-L1050) [凭据约束](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/adapter/postgres/agent_dispatch.go#L201-L223) [文本证据](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/application/text_receipt.go#L41-L65) [用量证据](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/execution/gateway/adapter/postgres/release_evidence.go#L52-L72)

**第三处，后台记录的 Key 与实际出站 Key 不同。** 派发用 `final_attempt_id` 指向技术成功尝试，业务兼容视图仍读 `ai.attempt.credential_id`。实验以派发 ID 关联请求，再取最终技术尝试的凭据版本前缀核对，未使用密钥文本。5 次技术尝试在业务视图只有 4 行。即使第一次就命中备用 Key，展示仍可能指向主 Key。历史详情应把“授权时的线路”和“实际发出的凭据”分开。[最终尝试](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/db/schema/18-agent-runtime.sql#L206-L245) [兼容视图](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/db/schema/36-text-releases.sql#L251-L277)

以上反事实条件只存在于隔离副本。**3/4 结清、0/4 凭据匹配仅描述这组样例，不能用于估计线上比例。** 这组实验的意义是确认前后依赖，以及现有回归测试还缺少哪些场景。

### 验证范围

| 证据 | 实际结果 | 局限 |
|---|---|---|
| Magpie 路由代码 | 按标签原样取出 `internal/routes`，最小模块引用原 provider 所需常量与函数，43 个上游测试通过，另做上述策略对照。 | 本机 Go 1.26.5，原模块声明 1.26.12，未构建完整 Magpie。 |
| Magpie 路由 UI | 用原前端资源和 4 份上游脚本，改用本机 Chrome 通道，所选 51 个测试节点通过，含 1,100 与 420 像素。 | 使用合成页面响应，计数包括子测试。未录制用户真实会话。 |
| Glowloom Agent | 隔离构建通过，6 个已有套件 48 项通过。另有 6 项选择器、共享配额与错误分类实验，8 组空闲并发对照，均通过。 | Redis 和执行代码为本地真进程。上游为桩或无上游。 |
| Glowloom Go | 10 项定向单元检查通过。基线跨进程选取 18 个顶层用例，首次有 6 个失败。在临时副本增加路径映射后 18 个通过。并行更新的 Agent 快照无需兼容映射也通过 18 个，含子测试共 45 个。 | 基线夹具引用 `common/tokens.js`，编译实际产物是 `common/injection.tokens.js`。新增故障实验单独列出，不计入通过数。 |
| 读模型核对 | 上述标准集产生 38 条业务请求，其中 33 条带发布 ID。历史视图返回 33 条，5 条无发布 ID 的 Agent 样例未覆盖。33 行历史尝试中没有正值 TTFT。 | 用例刻意混合新旧路径，覆盖范围与线上流量不同。TTFT 缺失不能解释为零延迟。 |

隔离库使用临时 PostgreSQL、Redis 和本机监听端口。测试结束后停止进程。本轮没有触发 CI，也未执行付费请求、线上部署核对、真实第三方中转透传验证或生产验收。此处归纳可复核的实验条件与计数，原始运行输出和本机探针不随知识库发布。

### 复核方法

- Magpie 在上述标签隔离运行 `go test ./internal/routes`，固定时钟和两个候选，逐策略重建状态并统计首位。浏览器脚本覆盖 `routing-agent-gone`、`routing-passed-over`、`routing-plan-windows`、`routing-went-on` 四组。完整应用、在线供应商与用户本机数据库都不在测试范围内。
- 织光的[原始跨进程夹具](../../../../backend/tests/aigateway/text_release_cross_test.go)与[本地 Pi 入口](../../../../agent/tests/fixtures/text-release-agent.mjs)可复核单线路基线。双 Key 变体需在隔离副本给 `Runtime.Channels` 注入同一目录，按实验 B 设置配额组、返回值和失联点。仅运行原套件不会触发这个变体。命令、后续回归场景与通过条件见[验证矩阵](../plan/02-独立AI网关迁移与验收计划.md#gw-qa)。

<a id="gw-comparison"></a>

## 06　外部合同与取舍

其他对照也支持把资格筛选和排序分开。LiteLLM 提供基于权重、RPM、TPM 的分配，以及并发、用量和时延策略。OpenRouter 提供允许回退、参数匹配和服务商限制等控制。两者可用来校准配置项。这些能力单独存在时无法替代 Glowloom 的业务授权和记账规则。[LiteLLM 路由策略](https://docs.litellm.ai/docs/router/learn/strategies) [OpenRouter 供应商选择](https://openrouter.ai/docs/guides/routing/provider-selection)

一个渠道可映射多个逻辑模型，同一上游项目也可能被不同线路使用。运营上的号池是可管理的凭据集合，真正的限制按配额组执行。不能把每把 Key 的剩余额度相加。组织、项目、模型族的共享限制及输入输出 Token 分开限流均有供应商实例，适配器要保留其原生语义。[OpenAI 限额说明](https://developers.openai.com/api/docs/guides/rate-limits) [Claude 限额说明](https://platform.claude.com/docs/en/api/rate-limits)

HTTP 对非幂等请求的自动重试有严格限制，429 的等待建议也不构成未计费凭证。若供应商明确提供按同一幂等键查询或恢复原操作的语义，优先恢复原操作。知识库中的全 500 场景应拆成“有未受理证据”和“执行结果未知”两组验收。[RFC 9110 9.2.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) [RFC 6585 第 4 节](https://www.rfc-editor.org/rfc/rfc6585.html#section-4)

请求模型、发出模型与响应模型可不同。直接服务以网关实际连接为准，第三方回包中的模型仅标记为供应商声明。只有具备可核对的下游回执才显示更深一跳。无应答的请求显示“最后尝试”或“未发出”，不能给出虚构的成功目标。追踪字段可对齐 OpenTelemetry 的模型与服务语义，并把本项目的路由、授权和计费字段单独版本化。其 GenAI 约定仍在演进。[OpenTelemetry GenAI 推理字段](https://github.com/open-telemetry/semantic-conventions-genai/blob/56cac97c800e7b669d0328098cf036583083690d/docs/gen-ai/registry/spans/gen_ai.client.inference.md#L56-L87)

**迁移时要收紧的边界。** 现在 Go 可能把多个明文候选下发。逐步改为签发受限引用，只有 Gateway 在选定后解析一把凭据。独立身份、独立访问策略和最小权限数据库账号。普通上游地址需审核协议、目标域名、实际连接地址及重定向。自托管端点使用单独批准的网络范围。凭据、认证头、签名链接和原始异常不进路由事件或浏览器。用出口访问控制配合代码依赖限制验证单一出口。[当前候选](https://github.com/StephenQiu30/glowloom/blob/b0173bd2afb6defdac178b5c4bb95fd043ecb73d/backend/internal/app/aigateway/agent_dispatch_control.go#L334-L383) [OWASP 出站目标校验](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) [OWASP 日志最小化](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html#data-to-exclude)

**选型结论。** 保留一个能核验业务授权、采购版本和原任务的执行层。若再加会自行换号的代理，应先证明可以关闭隐藏重试并逐笔返回采购凭证。只披露最终响应的中转按一个直接服务记录。其内部路径列为未知。调度策略的技术取舍和接受条件分别回到主设计与 PRD 维护。

<a id="gw-operations-evidence"></a>

## 07　把网关作为独立中转服务复核

2026-12-29，按产品定位修订。入口是调用方要购买或使用的模型服务。出站是网关选择的执行资源。二者间的准入、故障隔离、限额、排队与恢复是所有业务共用的职责。删除全部外部中转配置后，服务仍须能对授权客户端接单、治理流量和返回结果。

### 7.1 现有能力在哪一层

以下结论基于 [16adf54a2](https://github.com/StephenQiu30/glowloom/tree/16adf54a21e6e5ea1b44427b7fdb1ccc736873ee) 的代码与定向试验。外部部署中的其他代理规则没有按生产流量核实。

| 检查位置 | 可以确认 | 尚不能证明 |
| --- | --- | --- |
| [SDK 注册](../../../../backend/internal/execution/gateway/adapter/http/handler.go)、[调用方鉴权](../../../../backend/internal/execution/gateway/adapter/http/handler_sdk.go)、[授权记录](../../../../backend/internal/execution/gateway/adapter/postgres/grants.go) | Go 对应用开放模型与文本兼容接口。授权含身份、范围、模型、预算和有效期。对外授权令牌与上游凭据已经是不同对象 | 当前的 SDK 授权不能证明所有内部调用也有统一的服务级流量限制，组织预算也不能替代每分钟限额 |
| [独立角色健康接口](../../../../agent/src/modules/transport/http/gateway-health.controller.ts)、[启动装配](../../../../agent/src/main.ts) | 存活接口返回服务身份。排空时就绪返回 503。配置了数据库才检查 `SELECT 1`，未装数据库时默认就绪可为真 | 不能由进程在线推断可接付费新单，更无法推断某个模型、地域或账号健康 |
| [Go 准入](../../../../backend/internal/execution/gateway/adapter/postgres/store_admission.go)、[保存回执](../../../../backend/internal/execution/gateway/adapter/postgres/store_settlement.go) | 在 `bindAttempt` 分支，事务锁住额度组，核对并发和近一分钟请求。满足条件的连续三次发送前传输失败可触发 30 秒冷却，恢复阶段限制并行试探，回执可清除冷却 | 有发布的首尝试走 `reviewedRoute → insertAttempt`。不能据旧线路测试宣称每个发布、入口和真实端点均有相同熔断保护 |
| [Node 选择器](../../../../agent/src/modules/gateway/route-selector.service.ts)、[失败分类](../../../../agent/src/modules/gateway/gateway-failure.adapter.ts) | 优先级及轮询、共享 Redis 租约和滚动 RPM 已有实现。要求共享的候选在 Redis 不可用时拒绝，其他候选可本地计数。默认认证、配额耗尽、限流、端点冷却分别是 300、120、30、15 秒。已有等待提示会改变时长 | 端点冷却键含渠道和凭据版本。冷却到期与半开限额分属两件事。按组计数也未保证所有候选提供相同上限。没有由该段代码证明的租户级 TPM 或流量保留 |
| [网关编排](../../../../agent/src/modules/gateway/gateway-orchestrator.service.ts)、[接入检查](../../../../agent/src/modules/gateway/pi-catalog.service.ts) | 已有单次异常归类、派发及回执路径。接入中的验证可能发起模型调用 | 不能把真实生成验证直接放进定时探活。某个请求能否重发和后续新请求是否避开该端点需要各自判断 |

### 7.2 隔离复验与证据边界

从上述提交单独导出 Go 与 Agent。使用临时 PostgreSQL 18 空库、隔离 Redis、本地回环端口和合成候选。没有真实供应商、第三方中转或生产数据。两份选择器实例各持独立 Redis 连接，运行在同一个测试进程。以下数值只针对所列测试条件。

- Go 执行 [额度冷却和共享主备](../../../../backend/tests/aigateway/supplier_account_test.go)、[并发分组](../../../../backend/tests/aigateway/reconciliation_test.go)、[预留在线容量](../../../../backend/tests/aigateway/onboarding_test.go)及[备用与请求权限](../../../../backend/tests/aigateway/store_test.go)，6 个顶层用例通过。旧线路测试在冷却到期后允许一次试探，另一个并发请求避开该组，合格回执后恢复。
- Agent 首次运行缺少生成的 Prisma 客户端，3 个套件无法加载。按项目脚本生成客户端后，[运行时](../../../../agent/tests/gateway-runtime.test.ts)、[高可用](../../../../agent/tests/gateway-ha-resilience.test.ts)、[独立进程](../../../../agent/tests/standalone-gateway.test.ts)和[超时](../../../../agent/tests/gateway-timeout.test.ts)共 4 个套件 37 项通过，使用了单独的测试 Redis。
- 另在临时副本运行 6 个现状观察用例。下表的“观测”列是实际结果，最后一列才是目标。用例仅调用 `acquireRoute / recordFailure / release`，没有发送模型请求。

| 复核方法 | 观测 | 对设计与验收的影响 |
| --- | --- | --- |
| 两个选择器交替发出 400 个申请，同组上限 4，全部返回前不释放 | 恰有 4 个持有者 | 保留共享原子申请，在独立进程、异步任务及过期恢复上增加验收 |
| 两把 Key 共用 RPM 2，前两次分别取槽并归还，立即第三次申请 | 第三次未获槽 | 归还并发不退回滚动次数 |
| 同一渠道、地址和配额，凭据版本不同。给第一个记端点故障 | 第一个被跳过，第二个仍获槽 | 同一端点故障不能依靠逐 Key 冷却。需要区分端点、模型映射和凭据 |
| 同组两把 Key 与独立组各一，首组记 `rate_limit` | 同组两个均被跳过，独立组仍获槽 | 限流按实际额度边界隔离，禁止换同组 Key 突破控制 |
| 端点冷却 200 毫秒，确认冷却中被拒，等 300 毫秒后并发申请 20 次，上限 8 | 一次放行 8 个 | 现有 Node 选择器没有在该场景只放一个半开请求。跨实例试探需有现成组件和实测支持，缺失时不可开放 |
| 故意传入同组不同上限，第一把限 1 已占 1，第二把限 4 再申请 6 次 | 再获 3 个，合计 4 个 | 组上限应独立配置和编译。迁移遇不一致先标冲突，不从随机选中的成员推断组上限 |

上述第六项证明传入冲突值时的选择器行为，不能证明线上确有该配置。第三项与第五项只验证冷却键和到期后的准入，未模拟整套网络和业务授权。测试通过代表观测可复现，不代表新策略已实现。

### 7.3 外部实现对照

| 问题 | 一手依据和事实 | 织光拟采用的做法 |
| --- | --- | --- |
| 如何知道后端好不好 | Envoy 将主动检查和源自实际流量的被动异常检测结合，可分别看连接侧和上游事务错误。[健康检查](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/health_checking) · [异常剔除](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/outlier) | 无费用探测判断可达性，真实已授权请求证明模型可用性。入口拒绝、参数错误不计上游失败 |
| 如何保护服务和安全恢复 | Envoy 支持在途、待处理与重试预算等资源限制。Resilience4j 限制从打开转入半开时的试探数。[资源保护](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/upstream/circuit_breaking) · [熔断状态](https://resilience4j.readme.io/docs/circuitbreaker) | 过载保护、故障熔断与共享额度分层。恢复从少量请求开始，跨实例的承诺需单独验证 |
| 入口是否也要限制流量 | LiteLLM 在调用方、组织及模型等范围配置请求、Token 和并发限制，另提供模型组回退。[流量限制](https://docs.litellm.ai/docs/proxy/rate_limits) · [回退配置](https://docs.litellm.ai/docs/proxy/reliability) | 调用方超限不得靠改道绕过。替换模型必须满足用户与业务授权，默认优先保持同一已发布能力 |

这些对照用于确定治理维度。共享范围、试探数、故障阈值与降级条件属于待验证的业务要求。基础机制交给下列现成组件。见[服务定义](../design/02-独立AI网关与号池调度架构设计.md#gw-serving)和[运行验收](../plan/02-独立AI网关迁移与验收计划.md#gw-first)。

<a id="gw-reuse-evidence"></a>

## 08　Go、NestJS 和 Fastify 能直接复用什么

**结论**　沿用现有 Go 授权、网关进程、受控传输和出站额度。Go 的本地保护用已引入的扩展包。Nest 的单实例接口可用官方守卫，多实例共享入口优先验证 Fastify 官方插件自带的 Redis 存储。一个限制只启用一个执行方。熔断要先说清楚保护哪个对象。本次查到的 Fastify 熔断插件作用于 HTTP 路由，无法直接隔离同路径下的多个供应商。

### 8.1 依赖是谁维护的，适合放在哪

2026-12-29 从 [Go 依赖](../../../../backend/go.mod)、[Agent 依赖](../../../../agent/package.json)、[锁文件](../../../../agent/pnpm-lock.yaml)和实际加载版本核对。Go 1.26.12 使用 Gin 和 go-redis。Node 24.19.0 下 NestJS 12.6.3 的适配器实际加载 Fastify **5.12.8**，项目顶层另有 5.12.9。ioredis 为 6.2.0。下列未在项目声明的新包均为调研候选，隔离安装不修改业务依赖。

| 能力与维护方 | 已核到的实现 | 在织光的使用边界 |
| --- | --- | --- |
| Go 团队维护的扩展包 | [x/time/rate](https://pkg.go.dev/golang.org/x/time/rate#Limiter) v0.15.0 的令牌桶允许突发。[x/sync/semaphore](https://pkg.go.dev/golang.org/x/sync/semaphore) v0.25.0 支持权重、取消等待和立即尝试。[网页工具](../../../../backend/internal/app/agent/web.go)、[媒体处理](../../../../backend/internal/app/media/normalization.go)、[脚本提取](../../../../backend/internal/app/script/extraction.go)已使用 | 已有同一模块依赖，可直接配置本进程的平滑限速与并发。与严格每分钟窗口、跨副本额度分别定义。它们属于 Go 扩展仓库，区别于标准库 |
| Nest 官方限流 | [Throttler 6.8.0](https://github.com/nestjs/throttler/blob/v6.8.0/package.json) 支持 Nest 12。[Guard](https://github.com/nestjs/throttler/blob/v6.8.0/src/throttler.guard.ts)默认以 IP、控制器、处理函数和规则名构成键，[默认存储](https://github.com/nestjs/throttler/blob/v6.8.0/src/throttler.service.ts)在内存。支持 getTracker、generateKey 和替换存储。[官方说明](https://github.com/nestjs/docs.nestjs.com/blob/master/content/security/rate-limiting.md) | 适合单进程、明确按接口限制的操作。组织跨接口共用限额须先解析可信主体并使用一致键。官方文档列出的第三方存储不自动获得框架兼容保障 |
| Fastify 官方入口限流 | [rate-limit 11.3.1](https://github.com/fastify/fastify-rate-limit/blob/v11.3.1/index.js) 有 keyGenerator、作用时点、错误构造器和 ioredis 接口。[内置 RedisStore](https://github.com/fastify/fastify-rate-limit/blob/v11.3.1/store/RedisStore.js)默认由首次命中起设置过期时间 | 多副本共享入口首选验证路径。默认窗口并非精确滚动 60 秒。依赖失败禁止放行。与 Throttler 二选一，同主体同维度不叠加 |
| Nest 官方健康与 Fastify 进程过载 | [Terminus](https://github.com/nestjs/terminus) 12.2.1 可组合依赖检查，[官方健康检查示例](https://github.com/nestjs/docs.nestjs.com/blob/master/content/recipes/terminus.md)给出控制器和指标用法。[under-pressure](https://github.com/fastify/under-pressure) 可按事件循环、堆等进程负载快速返回服务不可用 | 保留现有 healthz 和 readyz 兼容合同，需要组合检查时引入指标。进程忙、共享并发耗尽、上游故障是三件事。避免全局插件把健康探测和原单恢复一并挡掉 |
| Fastify 官方路由熔断 | [circuit-breaker 4.0.4 源码](https://github.com/fastify/fastify-circuit-breaker/blob/v4.0.4/index.js)按注册的路由保护函数维护本地状态，在 onSend 观察耗时与状态码。快速返回的 429 不属于其 5xx 失败 | 只可作为独立入口的备选，当前不推荐在共用模型入口开启。onSend 的耗时判断不保证取消真实上游，也不能证明供应商未受理 |
| Go 和 Node 出站候选 | 检查 [Go 标准库目录](https://pkg.go.dev/std)、项目依赖、Nest 官方模块及现有受控传输，未找到直接满足按上游分域和跨副本共享的通用内建熔断器。[Sony gobreaker v2](https://github.com/sony/gobreaker) 与 [Nodeshift Opossum](https://github.com/nodeshift/opossum) 是独立维护库 | 按实际发起调用的进程选择。Go 最多保护到网关的独立边界，Nest 网关才看得到真实后端。若限定只能用框架官方实现，暂不开放缺少合格组件的能力，不自研替代品 |

**兼容性筛查。** 从 [npm 已发布元数据](https://registry.npmjs.org/@nest-lab%2fthrottler-storage-redis/1.2.0)核对，`@nest-lab/throttler-storage-redis@1.2.0` 对 Nest core/common 的 peer 范围最高列到 11。该包归属[社区项目](https://github.com/jmcdo29/nest-lab)，与 `@nestjs/throttler` 本体分开评估。没有强制安装或绕开 peer 校验。`@nestjs/terminus` 的就绪语义见 R7，探测对象限于合成备用线路和隔离 Redis。

### 8.2 隔离复验，记录失败和修正

**复验环境。** 首行在仓库提交快照的 Go 模块内用只读依赖运行。其余在独立目录正常解析 peer 依赖，启动两个 Node 子进程，每进程一个最小 Nest 应用，加载 Terminus 和 FastifyAdapter。使用 Fastify inject 进入应用路由。首轮 Redis 只监听本机随机端口，固化的[复验脚本](#gw-lab)只使用临时 Unix 套接字，每轮重建。主体 A/B 为服务端注入的合成夹具，未接入真实认证。出站库另用两个子进程和可控耗时函数。测试不包含反向代理、真实 HTTP 断流、多机网络、真实账务或收费请求。

| 编号与复现方法 | 观测结果 | 对应决策 |
| --- | --- | --- |
| R1　Go 的 Limiter，间隔 6 秒、突发 10，固定时钟 t 申请 11 次，t+5、t+6 再申请。另建独立实例。Weighted 总量 4，先取 3 再取 1 | 同刻第 11 次失败，第 5 秒仍拒绝，第 6 秒可再取一次。另一个实例同刻还能取 10 个。第 5 个并发被拒，归还 1 个才可再取 | 令牌桶、固定窗口、并发各自有不同合同。不能把“平均 10 次/分”承诺为“任意 60 秒最多 10 次” |
| R2　Nest ThrottlerGuard 全局装配，默认存储，ttl 60000 毫秒、limit 10。两个进程同一 IP、同一路径各发 11 次，随后请求第二个处理函数 | 合计 20 个 200 和 2 个 429，另一路径仍返回 200 | 证明默认按进程和处理函数区分。多副本共享额度不能只写一个装饰器 |
| R3　Fastify rate-limit 使用 Redis，同一命名空间与主体，两个进程分别从不同路径同时发 120 笔，60 秒上限 10 | 首轮只有 10 笔成功，超限返回 500，后续同主体仍有 Retry-After。改用 errorResponseBuilder 返回 Nest HttpException 后复测三轮，每轮 10 个 200、230 个 429，另一主体正常。断开 Redis 连接，业务处理函数未进入，默认错误仍为 500 | [默认错误构造](https://github.com/fastify/fastify-rate-limit/blob/v11.3.1/index.js)给 Error 加 statusCode，[Nest 默认过滤器](https://github.com/nestjs/nest/blob/v12.6.3/packages/core/exceptions/base-exception-filter.ts)只识别特定错误类型。要在适配层明确区分超限和依赖不可用 |
| R4　推荐装配。关闭插件全局钩子，在合成身份守卫后调用插件的 [createRateLimit](https://github.com/fastify/fastify-rate-limit/tree/v11.3.1#manual-rate-limit)，每次到达只调用一次，复用内置 RedisStore。将超限和依赖异常分别映射到 Nest HTTP 异常 | 未认证先得 401。三轮各 240 笔，同主体每轮放行 10、拒绝 230，复查 429 带等待秒数。另一主体正常。主动断开客户端后返回 503，处理函数调用数不变 | 优先走已认证身份的显式调用。网关[现有控制器](../../../../agent/src/modules/transport/http/ai-gateway.controller.ts)用 ServiceAuthGuard，普通 onRequest 早于它。不要从客户端头取租户，不在两个阶段重复计数。还需验证慢连接、Redis 主从切换和代理链 |
| R5　Fastify 路由保护，threshold 2、timeout 5000、resetTimeout 800 毫秒。先发两次 429 和一次 200，再让同一处理函数的 A 连续回 500。查询同路径 H 和另一个进程 A。等 950 毫秒后并发发 20 笔，处理函数延时 250 毫秒 | 429 后可服务。两次故障外显 500、503。H 被挡在同一路由，另一个进程的 A 仍正常。初次按单试探断言失败。记录并行处理峰值后连续三轮均为 **3**，17 笔返回 503。结论只适用于所测版本与装配 | 入口路由范围与后端故障范围不一致。不可用这个结果声称单实例只放 1 笔，更不保证集群单试探。未在业务启用 |
| R6　Opossum 10.0.0，每进程按 A/H 分开，最低 2 个样本、失败百分比阈值 50、resetTimeout 1000 毫秒，关闭库超时。A 连续两次模拟传输失败，H 正常。等 1200 毫秒后每进程 10 笔并发，试探保留 300 毫秒 | 两个进程内 A 都拒绝普通请求，H 可用。恢复时各 1 笔进入、9 笔拒绝，合计 **2/20**。不能推导全局 1/20 | 可进入单实例出站评估。需补流式完成、取消和分类。[源码](https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js)中 errorFilter 命中会发出 success，业务拒绝不能因此直接算作恢复成功 |
| R7　Nest Terminus 12.2.1。以 Redis PING 为必需项并设 500 毫秒上限，备用线路为可选项。第一个实例依次报告正常、模拟备用失效、断开该实例的 Redis 客户端。第二个实例保持连接 | `/readyz` 依次返回 200 ok、200 degraded、503 error。`/healthz` 三次均为 200，第二个实例仍为 200 ok | 复用官方[指标状态](https://github.com/nestjs/terminus/blob/1008495fcb0d5d6fff0da65a70537c53d8c7a2c3/lib/health-indicator/service/health-indicator-session.ts#L85-L103)和[聚合语义](https://github.com/nestjs/terminus/blob/1008495fcb0d5d6fff0da65a70537c53d8c7a2c3/lib/health-check/health-check.service.ts#L49-L62)。业务指定哪些依赖必需。可选线路故障只降低服务能力，关键依赖失联撤销对应实例的新单就绪。未测试真正的主从切换或生产摘流 |

**Go 侧取舍。** 另核对 [gobreaker v2.4.0 分布式实现](https://github.com/sony/gobreaker/blob/v2.4.0/v2/distributed_gobreaker.go)。其 SharedDataStore 要求提供锁与读写能力，Execute 在释放锁前调用受保护函数。若把整个长流包在函数内，同名保护域可能长时间串行等待。这是源码推论，未进行跨节点吞吐压测。当前真正的模型执行在 Nest 一侧，不能为使用此库把选路移回 Go，也不自行编写分布式锁适配。

**发布条件。** 在每个目标业务上记录执行组件、实际版本、键、时间语义、依赖中断行为、是否覆盖全副本及失效后的用户响应。REST、SSE 和异步任务分别验收。只在作用域、错误码和生命周期都经验证时启用。见[组件与替换约束](../design/02-独立AI网关与号池调度架构设计.md#gw-components)及[测试矩阵](../plan/02-独立AI网关迁移与验收计划.md#gw-qa)。

<a id="gw-lab"></a>

### 8.3 用同一套夹具复验七组组件行为

在仓库根目录执行。第一条用于复核观察，第二条增加 R6 的跨进程单次试探断言。两条命令独立运行，每次都重新创建环境。

```sh
node workspace/tests/fixtures/ai-gateway/run.mjs
node workspace/tests/fixtures/ai-gateway/run.mjs --assert-global
```

- **依赖与来源**　2026-12-29 在 macOS arm64、Go 1.26.12、Node 24.19.0、pnpm 12.4.2、redis-server 8.8.1 上复跑。工作树基线 `a5cd70c78`，含本轮未提交夹具。[Go 测试](../../../tests/fixtures/ai-gateway/limits_test.go)使用 backend 的只读模块图。[独立清单](../../../tests/fixtures/ai-gateway/manifest.json)和锁文件只用于临时安装。Fastify 顶层版本为 5.12.9，另断言 Nest 适配器实际使用 5.12.8，避免把顶层版本当作执行版本。
- **隔离方式**　[运行器](../../../tests/fixtures/ai-gateway/run.mjs)在临时目录执行冻结安装并禁用安装脚本。首次下载依赖可能需要网络。要求本机支持 Unix 套接字。Redis 关闭 TCP 端口和持久化。[副本](../../../tests/fixtures/ai-gateway/replica.mjs)只接受运行器指定的私有套接字，通过进程消息驱动合成请求。无需业务环境文件、真实密钥或数据库。结束时关闭子进程并清理临时目录。
- **读输出**　R2 对应 `throttler`，R3 对应 `default` 与 `mapped`，R4 对应 `subject`，R5 至 R7 分别对应 `route`、`outbound`、`health`。对照组预期的 500 是需要识别的接入问题。R4 单独检查未认证、超限、依赖故障和进入业务处理函数的次数。夹具仅模拟身份解析顺序，真实身份仍须由现有认证链提供。
- **判读结果**　普通模式两轮退出 0，表示复现了样本行为。加 `--assert-global` 的一轮退出 **2**，表示 R6 未达到全局一次。三轮 R5 峰值均为 3，R6 均为每进程 1 次、合计 2 次，R7 的就绪码均为 200、200、503。只有最后一行明确报告 R6 结果才按上述方式判读。进程异常、依赖安装失败或其他断言失败须单独排查。即使单次样本恰好只放行一次，也不能证明多机切换和故障重启时仍成立。

这些数据仅用于组件选型。上线前按[测试与验收计划](../plan/02-独立AI网关迁移与验收计划.md#gw-qa)对真实保护范围、流式请求和异步原单恢复分别验收。
