# Pi-Native 自研 AI 网关与动态计费重构需求

> 2026-12-24 · 本需求面向 Glowloom 类 OpenRouter 的自研 AI 网关完整重构，彻底收口旧版单线路核价与新统一网关并存的双轨遗留问题。
>
> **关联文档**：[主设计60 · Pi-Native 自研 AI 网关与动态计费架构设计](../design/01-PiNative自研AI网关与动态计费架构设计.md) · [产品交付 PRD45](../prd/01-PiNative自研AI网关与动态计费.md#aigw-ac) · [实施计划 Plan54](../plan/01-PiNative自研AI网关与动态计费实施计划.md#aigw-tasks) · [设计54 · Agent 服务 AI 运行时网关与 Prisma 数据层设计](../../02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md) · [视觉规范 DESIGN](../../../../DESIGN.md#管理表格)

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

Glowloom 的 AI 网关承担全站对话、Agent 推理、生图、生视频、音频与向量能力的统一接入、号池调度、多渠道路由、动态定价与精准积分结算，定位为**类 OpenRouter 的自研商业化 AI 网关**。

在现有演进过程中，底层已建成统一的多渠道/多 Key 号池网关（`ai.channel / ai.channel_credential / ai.logical_model / ai.logical_model_route / catalog.Router`），但上层仍叠加了历史遗留的单线路核价发布机制（`releaseManaged` + `PublishedChat/Media` + 异步冻结探测上架），导致以下严重体验与架构矛盾：

1. **接入与验证过重**：管理员接入供应商后，无法做到“只填一个 API Key 即开箱可用”；所有核心模型被卡在“待核价 / 规则待适配 / 暂无生效线路”，且缺乏直观、秒级反馈的连通性测试。
2. **多渠道路由名存实亡**：弹窗标题为“路由与定价”，但 `chat / image / video` 被 `releaseManaged` 屏蔽了多渠道优先级、权重与单线路启停配置；且平台销售价被强绑定到单条 `route_id`，导致多渠道主备切换与稳定定价冲突。
3. **计费基准缺失与重复录入**：未提供平台级全局汇率与默认倍率配置，管理员每次配置美元模型都需要手动输入美元汇率及样本 Token 才能试算发布；平台业务基准（`1 积分 = 0.1 元`，即 `1 元 = 10 积分`，默认销售倍率 `1.1`）未在配置流中自动继承。
4. **后台交互不符合规范且状态语义冲突**：管理表格外层已展示启用 `Switch`，弹窗内又重复定义“全局启用” `Switch`；表格行开关处于打开态却并排显示“不可用”；操作列使用宽文本按钮而非符合 [DESIGN.md](../../../../DESIGN.md#管理表格) 规范的图标按钮。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 平台管理员 | 选厂商、只填一个 API Key 即可验证并上线模型；全局统一配置美元汇率（如 `1:8`）和默认倍率（`1.1`）；在一个清晰界面管理多渠道主备路由、多 Key 号池、定价与毛利统计 | 不再手填样本试算或被“规则待适配”阻塞；每笔请求可追溯命中渠道、Key、成本与毛利 |
| 创作者（终端用户） | 消费前看到准确清晰的积分预期或单价，生图/视频提交前即知消耗多少积分，实际扣费与展示口径完全一致；上游单渠道故障时无感自动切换 | 不感知底层渠道与号池切换；失败不扣费、动态 Token 消费多退少补 |
| 研发与架构 | 复用 `@earendil-works/pi-ai` 40+ 厂商协议驱动与内置阶梯价目表，彻底清除双轨网关与旧核价历史包袱；金融级钱包账本保留在 Go 单一权威内 | 严禁继续叠加兼容层；`ai.account / ai.hold / ai.money_event` 守恒约束不被破坏 |

### 1.2 系统边界与明确排除项

- **本次完整重构范围**：
  1. **全局计费基准**：持久化平台级 `usd_to_cny_rate`（默认 `8.00`）与 `default_sale_multiplier`（默认 `1.1`），锚定账本固定换算比 `1 元 = 10 积分`（`1 积分 = 0.1 元 = 100,000 micros`）。
  2. **Agent 统一 Pi-Native 运行时网关**：所有运行时数据面统一收口到 `agent/src/modules/gateway/`，直接原生读取 `@earendil-works/pi-ai` 内置 40+ 厂商协议驱动与阶梯价目表（含 `input / output / cacheRead / cacheWrite / tiers`），并统一承接文本、生图、异步媒体转发、Redis 号池/多渠道路由（`RouteSelectorService`）、轻量鉴权探测与用量归一化；Go 不再维护重复的数据面路由与厂商协议适配器。
  3. **一键接入与轻量验证**：填 API Key 即自动完成免费轻量鉴权、拉取/匹配模型目录、继承全局汇率与倍率并直接生效；提供按需的线路/Key 级 Smoke Test。
  4. **对外售价与底层采购解耦**：平台售价（`sale_tariff`）归属逻辑模型 `ai.logical_model`；采购成本（`purchase_tariff`）归属渠道线路 `ai.logical_model_route`；支持目录倍率、自定义单价（按 Token / 按张 / 按秒 / 按次）、上游透传与免扣费 4 种模式，修改即直接生效，不引入多版本定价包袱。
  5. **全仓单轨路由与计量闭环**：全仓仅保留 `agent/src/modules/gateway/route-selector.service.ts` 一套路由与号池调度引擎（Priority 主备、Weight 权重、Redis 滑动窗口 RPM/并发租约、精细冷却熔断），Go 仅负责下发候选计划与执行 `Quote → Hold → Settle → Usage Ledger` 闭环。
  6. **管理后台重构与旧代码清退**：按 [DESIGN.md](../../../../DESIGN.md#管理表格) 重构 `/admin/models` 列表、图标操作按钮、无重复开关的路由与定价 Dialog、全局计费设置弹窗与用量毛利看板；物理删除 `releaseManaged` 双轨及旧核价组件。
- **明确排除项（非目标）**：
  - 不重写已有金融级钱包账本（`ai.account / ai.hold / ai.money_event / ai.credit_grant_order / ai.credit_correction`）。
  - 不将 Go 账本事务迁移至 Node 服务（账本与权限始终由 Go Backend 唯一持有）。
  - 不在本次范围内引入外部第三方支付渠道或会员充值体系改造（归属 [Plan32](../../../archive/legacy-docs/plan/32-创作积分与会员权益实施计划.md)）。

### 1.3 现状问题证据清单

| 问题 ID | 严重度 | 现状、影响与代码证据 |
| --- | --- | --- |
| `PROB-AIGW-01` | **P0** | **双轨分裂导致多渠道路由失效**：`frontend/src/components/ai-service/gateway-labels.ts`（L16–22）将 `chat / image / video` 全部标为 `releaseManaged`，导致 `model-routes-sheet.tsx`（L256–280）在保存时完全跳过 `routes` 和 `pricing_mode`，底层 `backend/internal/gateway/catalog/router.go` 已实现的主备/权重/号池调度无法在前端配置和生效。 |
| `PROB-AIGW-02` | **P0** | **售价与单条线路强绑定，无法支撑多渠道容灾与稳定定价**：`model-routes-sheet.tsx`（L73–76）及旧核价表将 `PublishedChat / PublishedMedia` 绑定到单一 `route_id`；未硬编码规则的新模型（如 `gpt-image-2`）直接卡死在“规则待适配”，无法上线。 |
| `PROB-AIGW-03` | **P0** | **缺少全局汇率与默认倍率，接入流程过重**：`direct-text-review.tsx`（L28、L74）将倍率写死为 `1`、美元汇率 `fx` 做成组件内临时空字符串，每次配置均需手填汇率与样本 Token 并走 `onboarding.go` 重型异步冻结探测，违背“填一个 API Key 即用”的目标。 |
| `PROB-AIGW-04` | **P1** | **管理后台 UI 违背规范且状态矛盾**：`unified-gateway-console.tsx` 操作列使用宽文本按钮「路由与定价」而非图标按钮；外层表格 `Switch` 打开态却显示“不可用”；`model-routes-sheet.tsx`（L326–341）重复渲染“全局启用” `Switch`，且保存按钮与发布价格割裂。 |
| `PROB-AIGW-05` | **P1** | **用量统计缺少完整毛利与号池观测视角**：`ai.gateway_request` 仅有 `charged_credits`，缺少 `sale_micros / purchase_micros / margin_micros` 汇总，难以在后台一眼核对单模型/单渠道/单 Key 的收入、成本与毛利。 |

---

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路与架构取舍 | 对应设计章节 | 确认状态 |
| --- | --- | --- | --- |
| `PROB-AIGW-01` | 彻底收口三轨分裂：全部运行时数据面（协议转发、Pi-AI 目录、轻量验证、号池与多渠道路由）统一收口到 `agent/src/modules/gateway/`（沿用 [设计54](../../02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md)）；Go 仅保留薄控制面配置与唯一金融账本，移除 `releaseManaged`、旧 `onboarding` 及 Go 侧重复的数据面执行路径。 | [设计60 §1、§2](../design/01-PiNative自研AI网关与动态计费架构设计.md#arch-overview) | 已确认（Agent 统一运行时网关 + Go 薄控制面与账本） |
| `PROB-AIGW-02` | 平台售价（`sale_tariff_json`）归属逻辑模型，采购成本归属渠道线路；提供 4 种统一定价模式（目录倍率 / 自定义单价 / 上游透传 / 免费），由单一 `TariffEngine` 同时驱动 Quote、Hold、Settle。 | [设计60 §3](../design/01-PiNative自研AI网关与动态计费架构设计.md#pricing-engine) | 已确认 |
| `PROB-AIGW-03` | 新增 `ai.gateway_billing_config` 持久化全局美元汇率（默认 `8.00`）与默认销售倍率（`1.1`），锚定 `1 积分 = 0.1 元`；供应商接入时只填 API Key 即自动轻量鉴权、同步匹配 `pi-ai` 目录与官方价、自动套用基准价并生效上线。 | [设计60 §2.2、§3.1](../design/01-PiNative自研AI网关与动态计费架构设计.md#zero-friction-onboarding) | 已确认（`1:10` 积分、`1:8` 汇率、`1.1` 倍率） |
| `PROB-AIGW-04` | 严格对齐 [DESIGN.md](../../../../DESIGN.md#管理表格)：操作列改为图标按钮打开 `shadcn Dialog`；移除弹窗内重复 `Switch`；表格区分“总开关”与“运行态 Badge”；弹窗拆为「路由与号池」「定价与积分」双 Tab，统一底部「保存并生效」。 | [设计60 §5](../design/01-PiNative自研AI网关与动态计费架构设计.md#admin-ui-contract) | 已确认 |
| `PROB-AIGW-05` | 扩展 `ai.gateway_request` 与 `ai.gateway_attempt` 落库 `sale_micros / purchase_micros / margin_micros / usage_summary_json`，后台「请求与用量」支持按模型/渠道/Key/用户聚合统计与明细下钻。 | [设计60 §4](../design/01-PiNative自研AI网关与动态计费架构设计.md#telemetry-ledger) | 已确认 |

---

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| `FR-AIGW-01` | `PROB-AIGW-03` | 平台管理员打开「计费基准」设置并保存 | 读取/更新 `ai.gateway_billing_config` 中的 `usd_to_cny_rate`（> 0，默认 `8.00`）与 `default_sale_multiplier`（> 0，默认 `1.1`）；只读展示账本基准 `1 积分 = 0.1 元`（`100,000 micros`）。更新后所有采用全局继承的逻辑模型动态生效，不改写历史已结算账单。 | 后端 API 集成测试 + 前端表单测试 |
| `FR-AIGW-02` | `PROB-AIGW-03` | 管理员在「添加供应商」中选择厂商并仅填写一个 API Key | 默认带出厂商 Base URL 与协议；点击「验证并接入」后执行免费轻量鉴权（拉取 `/models` 或鉴权探测），失败直接通过 Sonner 与内联详情返回真实 HTTP 状态码与原因；成功后自动匹配 `pi-ai` 内置目录与价目表，自动按全局汇率与默认倍率生成逻辑模型售价并直接上架生效。 | 渠道接入集成测试（正常/401/403/超时） |
| `FR-AIGW-03` | `PROB-AIGW-01` | 管理员在「供应商与号池」中管理某渠道的多把 API Key | 支持新增、停用、排空（draining）、删除 Key，并配置权重、RPM 上限、最大并发数与配额组；展示每把 Key 的最近验证时间与实时冷却状态（来自 `catalog.Router`）；提供一键「连通性测试」按钮秒返状态码与耗时。 | 号池调度与冷却集成测试 |
| `FR-AIGW-04` | `PROB-AIGW-01` | 管理员在「模型与路由」中配置任意能力（对话/图片/视频/音频/向量）模型的路由 | 所有能力模型均支持配置多条上游渠道线路的 `priority`（0 为主渠道，数值越大优先级越低）、同级 `weight`、单线路独立开关，以及按需触发单线路「Smoke Test」查看真实 TTFT、状态码与错误摘要。请求执行时自动按优先级故障转移、同级权重分发，401/404/429 触发三级精细冷却。 | `catalog.Router` 故障转移与号池切换测试 |
| `FR-AIGW-05` | `PROB-AIGW-02` | 管理员在逻辑模型「定价与积分」Tab 中选择计费模式并保存 | 支持 `catalog_multiplier`（继承 `pi-ai`/内置目录价 × 全局汇率 × 倍率）、`custom_tariff`（自定义按 Token/按张/按秒/按次单价）、`passthrough`（上游实费 × 汇率 × 倍率）与 `free` 4 种模式；保存后直接生效，**任何新模型均可通过自定义单价立即生效，不再出现“规则待适配”卡死**。 | 定价引擎单元测试（5 类能力 × 4 种模式） |
| `FR-AIGW-06` | `PROB-AIGW-02`、`PROB-AIGW-03` | 终端用户在对话、画布或工作室选择模型/参数并发起生成 | 调用统一 `Quote` 接口，按逻辑模型当前定价精确计算并展示预计消耗积分（生图/视频按参数精确到具体积分数，对话明示积分费率与预估上限）；发起时按当次报价冻结积分（`ai.hold`），完成后按上游真实 `usage`（含缓存读写与长上下文阶梯）或媒体交付结果结算并释放多余冻结，失败全额退回。 | Quote → Hold → Settle 端到端对账测试 |
| `FR-AIGW-07` | `PROB-AIGW-04` | 管理员浏览 `/admin/models` 列表并点击行内图标按钮 | 严格遵循 `DESIGN.md`：操作列仅展示带 `aria-label` 与 Tooltip 的图标按钮打开 `shadcn Dialog`；外层表格保留唯一的总启用 `Switch`（当无有效线路或未配置有效定价时禁用并提示原因），同时以独立状态 Badge 区分 `已生效 / 待定价 / 无有效线路 / 已停用`；Dialog 内不重复放置全局开关，底部统一单一「保存并生效」按钮。 | 前端组件单测 + 浏览器验收 |
| `FR-AIGW-08` | `PROB-AIGW-05` | 管理员查看「请求与用量」页或按维度筛选 | 每笔请求持久化模型、命中渠道与 Key、延迟/TTFT、Token/媒体用量明细、`sale_micros`、`purchase_micros`、`margin_micros`、`charged_credits` 与错误码；支持按时间、模型、渠道、Key、状态筛选并展示顶部收入/成本/毛利/成功率汇总。 | 请求台账与聚合查询测试 |

### 3.2 非功能需求

| 规格 ID | 维度 | 可量化指标与约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-AIGW-01` | 账本一致性与零错账 | 任意单笔或并发请求满足：`展示口径 == 冻结快照口径 == 结算扣费口径`；`ai.account` 与 `ai.money_event` 守恒约束 100% 成立，异常或超时未发送请求退款率 = 100%。 | Go 并发与故障注入回归测试 |
| `NFR-AIGW-02` | 架构洁净度（零历史双轨） | 重构完成后，代码库中 `releaseManaged`、旧单线路核价前端组件（`DirectTextReview / MediaPricingReview / CustomCatalogTariffForm / ChannelPricingReview`）及旧 `ai.model / ai.route / onboarding` 上架强制依赖清零。 | 静态引用扫描 + CI 编译与全量单测 |
| `NFR-AIGW-03` | 安全与权限底线 | 全部 `/api/admin/ai-gateway/*` 仅允许 `platform_admin` 访问，普通用户返回 `403`；加密凭据明文永不写入日志、错误回执或前端响应；出站请求统一防 SSRF。 | Go 权限测试 + 脱敏日志审计 |
| `NFR-AIGW-04` | 接入与切换性能 | 填 API Key 轻量验证响应 P95 ≤ 3 秒（受上游网络影响时 10 秒超时并给明确提示）；同模型主备故障转移切换开销 ≤ 50ms（不含上游耗时）。 | 模拟上游超时/429/500 集成基准测试 |
