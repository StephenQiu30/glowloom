---
owner: backend
status: active
---

# Pi-Native 自研 AI 网关与动态计费架构设计

独立部署的[架构评审稿](../design/02-独立AI网关与号池调度架构设计.md)补充服务入口、限流与熔断组件复用、号池调度与运行诊断。第 4 节描述既有设计目标，现有实现差异见[源码与实验](../research/01-Magpie与织光AI网关路由调研.md#gw-current)。

> 关联需求：[需求41 · Pi-Native 自研 AI 网关与动态计费重构需求](../requirement/01-PiNative自研AI网关与动态计费重构需求.md) · 关联产品：[PRD45 · Pi-Native 自研 AI 网关与动态计费](../prd/01-PiNative自研AI网关与动态计费.md#aigw-ac) · 关联计划：[Plan54 · Pi-Native 自研 AI 网关与动态计费实施计划](../plan/01-PiNative自研AI网关与动态计费实施计划.md#aigw-tasks) · 关联设计：[设计54 · Agent 服务 AI 运行时网关与 Prisma 数据层设计](../../02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md) · 视觉规范：[DESIGN.md](../../../../DESIGN.md#管理表格)

<a id="arch-overview"></a>

## 1. 架构总览与服务职责边界


Go 网关维护渠道、凭据和路由，Agent 负责协议适配与用量归一。官方目录任务只写参考资料。核价服务生成采购和销售明细，发布服务绑定渠道、模型版本与验证证据。创作、画布、工作室共用 Go 报价与账本。Pi 可补充名称和上下文窗口，不能授权上架。

<a id="zero-friction-onboarding"></a>

## 2. 接入与官方目录同步

1. 用管理员提供的凭据只读发现模型。公开价目抓取不携带凭据，来源限定为[火山方舟](https://docs.volcengine.com/docs/ark/model-pricing)、[DeepSeek 中国](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)和 [OpenAI](https://developers.openai.com/api/docs/pricing/)。同步任务独立于在线请求，支持定时执行、手动重跑与离线回放。
2. 验证币种、单位、档位、适用时间、模型版本和计量参数。仅用审核过的映射将官方名称关联到上游 ID。发布地区、协议、端点、版本或费率不唯一时停止，禁止按厂商图标或名称前缀回退。方舟托管的 DeepSeek 不继承 DeepSeek 直连价。
3. 复用 catalog.source_evidence、upstream_model、upstream_revision、reference_tariff、reference_item 和能力 profile。记录来源、观察时间与内容摘要。相同内容重跑无变化，新证据和明细在事务内追加，校验失败整体回滚。保留历史报价和已发布版本，普通应用账号无权写官方证据。
4. 连接只保存路由和已验证的目录身份。通过已有 text-releases、media-releases 的 preview 与 confirm 核价发布。管理员核对公示价、采购依据、汇率、倍率、售价及样例积分。确认前复核路由和凭据，过期预览需重算。审核后的合同价优先，缺合同需明确采用公示价。版本切换记录操作者及时间。

<a id="pricing-engine"></a>

## 3. 统一计价与快照

| 渠道 | 匹配与拒绝条件 |
| --- | --- |
| 方舟 | 视频区分分辨率、模型、参考视频、时长、宽高、帧率和最低用量。图片区分输入张数、免费额度、像素段、图层。促销期限不明不推算。 |
| DeepSeek | 北京时间、峰谷、缓存命中与未命中、输出分开。按供应商有效时段选档，保留计量时刻。 |
| OpenAI | 标准服务层区分长短上下文、缓存读写期限，图像区分文本输入、图片输入、缓存和输出。拒绝将批处理价用作在线价。 |

按每项用量乘以对应费率除以计量单位，分别汇总采购和销售金额。复用既有定点金额、汇率和积分换算，汇总后再取整。报价携带模型、规格、版本、有效期与参数摘要。相同参数的确定性任务预估 25 积分即冻结 25，禁止固定安全倍数。用量不确定时明确授权上限。成功按原快照核销、释放余额，失败释放，未知结果对账。相同请求重放不得重复扣款。禁止用历史任务验证新价格或在请求时抓网页。

<a id="telemetry-ledger"></a>

## 4. 路由、号池调度与用量毛利统计

### 4.1 统一调度闭环（全面收口到 Agent `RouteSelectorService`）

所有 5 类能力请求在 Go 冻结积分并下发 `ResolveDispatchPlan` 后，统一由 `agent/src/modules/gateway/` 执行：
1. Go 根据逻辑模型读取所有 `enabled = true` 的 `ai.logical_model_route` 及所属渠道下所有 `state = active` 的 `ai.channel_credential`，拼装候选列表下发给 Agent。
2. Agent `RouteSelectorService.acquireRoute` 执行统一调度：
   - 按 `route.priority` 升序分梯队（0 为主渠道，1 为备用）；
   - 同梯队按 `route.weight × credential.weight` 权重调度；
   - 原子申请 Redis 滑动窗口 RPM 与 Lease 并发槽位。
3. 统一协议执行与失败精细冷却：
   - 文本/对话/推理/兼容生图走 `@earendil-works/pi-ai` 驱动；异步媒体/向量走 `ImageGatewayService / MediaGatewayService`（受控 `undici`）。
   - 发送前确定失败或 `401/403/404/429/5xx` 时，按错误域精细冷却（单 Key / 配额组 / 端点），自动重试切换下一把 Key 或备用线路，每次尝试记录归并上报 Go `ai.gateway_attempt` 与 `ai.gateway_request`。

### 4.2 用量与经营统计 API

- `GET /api/admin/ai-gateway/requests`：分页明细（含模型、命中渠道与 Key 名称、延迟/TTFT、Token/规格、售价元、采购元、毛利元、实扣积分、状态、错误码）。
- `GET /api/admin/ai-gateway/analytics/summary`：按时间窗聚合总请求数、成功率、P95 延迟、总消耗积分、总收入（CNY）、总采购成本（CNY）、净毛利与毛利率，并支持按模型 / 渠道 / 号池 Key 分组排行。

---

<a id="admin-ui-contract"></a>

## 5. 管理后台信息架构与 UI 契约（对齐 DESIGN.md）

复用供应商接入框、模型表格和路由与定价弹窗。无有效渠道显示无有效线路，未匹配计量规则显示待定价，已匹配未确认显示待发布。只有有效发布且可报价才能在创作工具显示。批量请求由后端校验权限、处理并回传分页，移动端分行展示筛选与选择栏。

## 6. 迁移与回退

先对存量模型只读比对，列出精确匹配、未匹配和价格变化。保留历史证据及合同定价。按供应商逐步切换，停止从 Go 预设和 Pi 复制采购价。回退时停用同步任务并保留上次有效发布，禁止覆盖历史证据或批量清库。
