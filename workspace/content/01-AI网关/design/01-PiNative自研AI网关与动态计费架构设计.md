---
owner: backend
status: active
---

# Pi-Native 自研 AI 网关与动态计费架构设计

> 关联需求：[需求41 · Pi-Native 自研 AI 网关与动态计费重构需求](../requirement/01-PiNative自研AI网关与动态计费重构需求.md) · 关联产品：[PRD45 · Pi-Native 自研 AI 网关与动态计费](../prd/01-PiNative自研AI网关与动态计费.md#aigw-ac) · 关联计划：[Plan54 · Pi-Native 自研 AI 网关与动态计费实施计划](../plan/01-PiNative自研AI网关与动态计费实施计划.md#aigw-tasks) · 关联设计：[设计54 · Agent 服务 AI 运行时网关与 Prisma 数据层设计](../../02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md) · 视觉规范：[DESIGN.md](../../../../DESIGN.md#管理表格)

<a id="arch-overview"></a>

## 1. 架构总览与服务职责边界

本次重构遵循 [设计54](../../02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md) 的既定权威边界，采用 **「Agent 唯一 AI 运行时网关（`@earendil-works/pi-ai`）+ Go 极薄控制面与唯一金融账本」** 架构，彻底消灭“Go 一套路由 + Agent 一套路由 + 旧核价一套流程”的三轨历史债务。

```mermaid
flowchart TB
    subgraph Clients["调用方"]
        Web["前端创作页 / 对话 / 工作室"]
        Admin["管理后台 /admin/models"]
        SDK["外部 OpenAI 兼容 API"]
    end

    subgraph GoControl["Go Backend · 极薄控制面 + 唯一金融账本"]
        Config["全局计费基准<br/>ai.gateway_billing_config<br/>1积分=0.1元 · 汇率1:8 · 倍率1.1"]
        Catalog["统一配置存储<br/>ai.channel / ai.channel_credential<br/>ai.logical_model / ai.logical_model_route"]
        Pricing["统一动态计价裁判<br/>internal/gateway/pricing<br/>Quote · Hold · Settle 同源"]
        Ledger["金融级钱包账本（保留）<br/>ai.account / ai.hold / ai.money_event"]
        Telemetry["全链路请求与毛利台账<br/>ai.gateway_request / ai.gateway_attempt"]
    end

    subgraph AgentGateway["Agent 服务 · 唯一 AI 运行时网关 (agent/src/modules/gateway)"]
        PiCatalog["原生读取 @earendil-works/pi-ai<br/>40+ 厂商目录 · 阶梯价 · 轻量探测 & Smoke Test"]
        Router["唯一路由与号池引擎 (RouteSelectorService)<br/>Priority 主备 · Weight 权重 · Redis 滑动窗口 · 精细冷却"]
        Executor["统一协议执行层<br/>Pi-AI (对话/推理/生图) + 受控 undici (视频/音频/向量)"]
        Normalizer["用量归一化 (UsageNormalizerService)<br/>input / cacheRead / cacheWrite / output / 媒体规格"]
    end

    Admin --> Config
    Admin --> Catalog
    Admin -. "gRPC: 目录 / 鉴权 / Smoke Test" .-> PiCatalog
    Web --> Pricing
    SDK --> Pricing
    Pricing --> Ledger
    Pricing -->|"ResolveDispatchPlan (候选线路 + 凭据)"| Router
    Router --> Executor
    Executor --> Normalizer
    Normalizer -->|"SettleDispatch (归一化用量)"| Pricing
    Pricing --> Telemetry
```

### 1.1 权威分工硬约束（全仓零重复实现）

| 模块 | 唯一拥有者 | 职责边界 |
| :--- | :--- | :--- |
| 钱包余额、冻结、结算、退款、预算 | Go Backend（`ai.account / ai.hold / ai.money_event`） | 保持现有不可变账本与守恒约束不变；账本换算固定 `MicrosPerCredit = 100_000`（`1 积分 = 0.1 元`）。 |
| 全局计费基准、渠道、号池、逻辑模型、路由配置 | Go Backend（`ai.gateway_billing_config` 及 `ai.channel* / ai.logical_model*`） | 唯一管理写入口；加密凭据仅在 Go 解密并在下发 `ResolveDispatchPlan` 或探测请求时单次传递。 |
| 40+ 厂商目录与官方阶梯价目表 | Agent 服务（直接原生读 `@earendil-works/pi-ai`） | 通过内部 RPC/HTTP 暴露目录、厂商预设与官方价给 Go，**零 JSON 导出同步脚本**，随 `@earendil-works/pi-ai` 升级即时生效。 |
| 渠道轻量鉴权与线路 Smoke Test | Agent 服务（复用 `pi-ai` + `OutboundHttpService`） | 统一承接 `/models` 拉取验证与最小载荷 Smoke Test，返回真实 HTTP 状态码、延迟与原始错误。 |
| 号池配额、多渠道路由与全能力转发 | Agent 服务（`agent/src/modules/gateway/`） | 全仓唯一数据面：`RouteSelectorService`（Redis 滑动窗口 RPM/并发 + 优先级/权重 + 精细冷却）、`GatewayOrchestratorService`、`ImageGatewayService`、`MediaGatewayService` 与 `UsageNormalizerService`。 |

---

<a id="zero-friction-onboarding"></a>

## 2. 一键接入（只填 API Key）、目录同步与轻量验证

### 2.1 Agent 原生 Pi-AI 目录服务（零同步脚本）

- `agent` 服务新增 `PiCatalogService`（位于 `agent/src/modules/gateway/`），直接原生读取 `@earendil-works/pi-ai` 内置的 40+ 厂商模型目录与阶梯价目表（含 `id / name / api / provider / baseUrl / input / reasoning / contextWindow / maxTokens / cost.{input, output, cacheRead, cacheWrite, tiers}`），通过内部控制端点暴露给 Go Backend。
- 升级 `@earendil-works/pi-ai` 即可自动获得新模型与最新官方价，无需在 Go 端维护静态 JSON 副本；同时对 OpenRouter 等自带动态定价 API 的聚合商，拉取 `/api/v1/models` 时直接附带上游实时价格。

### 2.2 一键接入流程（只填 API Key 即用）

```mermaid
sequenceDiagram
    participant Admin as 管理员
    participant API as Go Admin API
    participant Up as 上游供应商
    participant DB as PostgreSQL (ai.*)

    Admin->>API: POST /api/admin/ai-gateway/channels/quick-connect<br/>{ preset_id, api_key, base_url?(可选), name?(可选) }
    API->>Up: 轻量鉴权探测（GET /models 或厂商轻量端点，超时 10s）
    alt 鉴权失败 (401/403/网络错误)
        Up-->>API: 错误状态码与原始摘要
        API-->>Admin: 返回明确错误原因（不写入脏数据）
    else 鉴权成功
        Up-->>API: 可用模型列表 + 耗时 ms
        API->>API: 与 Pi-Native 目录匹配规格 & 官方基准价
        API->>DB: 单事务写入：<br/>1. ai.channel + 加密 ai.channel_credential<br/>2. 匹配/创建 ai.logical_model（自动套用全局汇率 1:8 & 倍率 1.1）<br/>3. 写入 ai.logical_model_route（含采购基准价）
        API-->>Admin: 返回新渠道、已自动生效模型数、待自定义定价模型数及探测耗时
    end
```

### 2.3 两层轻量验证（彻底废除重型异步冻结探测）

| 验证层级 | 接口 | 行为与成本 | 返回内容 |
| :--- | :--- | :--- | :--- |
| **渠道/Key 连通性测试** | `POST /api/admin/ai-gateway/channels/:id/credentials/:credId/test` | 免费调 `/models` 或轻量鉴权端点，更新 `last_verified_at` | `{ ok, status_code, latency_ms, model_count, error_message }` |
| **线路级按需 Smoke Test** | `POST /api/admin/ai-gateway/routes/:routeId/smoke-test` | 按管理员点击触发一次最小载荷调用（文本 `max_tokens=1` / 向量单短词），**不进入用户计费账本** | `{ ok, status_code, ttft_ms, total_ms, preview, error_message }` |

---

<a id="pricing-engine"></a>

## 3. 统一动态计价引擎与数据模型

### 3.1 核心解耦原则

- **对外售价归属 `ai.logical_model`**：用户端展示、Quote 预估、Hold 冻结与 Settle 结算只依赖 `ai.logical_model` 的当前定价（`sale_tariff_json`），不维护额外版本化状态；历史请求在结算时已将实际 `sale_micros / purchase_micros / margin_micros / charged_credits` 固化在账单里。
- **采购成本归属 `ai.logical_model_route`**：每条线路维护自身进货价（`purchase_tariff_json`），实际命中哪条线路就按哪条线路核算 `purchase_micros` 与毛利。

### 3.2 数据库表结构变更（`backend/db/schema/28-ai.sql`）

1. **新增平台级计费基准表 `ai.gateway_billing_config`**（单行表，强制 `id = 1`）：
   ```sql
   CREATE TABLE ai.gateway_billing_config (
     id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
     micros_per_credit bigint NOT NULL DEFAULT 100000 CHECK (micros_per_credit = 100000),
     usd_to_cny_rate numeric(12, 6) NOT NULL DEFAULT 8.000000 CHECK (usd_to_cny_rate > 0),
     default_sale_multiplier numeric(10, 4) NOT NULL DEFAULT 1.1000 CHECK (default_sale_multiplier > 0),
     updated_by uuid,
     updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
   );
   ```
2. **增强 `ai.logical_model`**（收口唯一售价来源，移除 `current_release_id` / `legacy_model_ids_json` 桥接依赖）：
   - `pricing_mode`：`catalog_multiplier` | `custom_tariff` | `passthrough` | `free`
   - `sale_multiplier numeric(10, 4)`：可为空（为空表示继承全局 `default_sale_multiplier = 1.1`）
   - `sale_tariff_json jsonb`：统一计价结构（见 §3.3），修改直接生效，不引入多版本定价状态
   - `pricing_ready boolean`：是否具备有效可计算定价（`free` / `passthrough` / 具备有效单价的 `catalog_default` 或 `custom`）
3. **增强 `ai.gateway_request` 与 `ai.gateway_attempt`**：
   - `ai.gateway_request` 新增：`sale_micros bigint`、`purchase_micros bigint`、`margin_micros bigint`、`usage_summary_json jsonb`、`route_id uuid`、`credential_id uuid`。
   - `ai.gateway_attempt` 复用已有 `latency_ms / ttft_ms / usage_json / purchase_micros / failure_code / failure_message`。
4. **物理清理旧表与旧视图依赖**：
   - 废除前端与后端网关路径对 `ai.model / ai.model_sale / ai.route / ai.route_purchase / ai.supplier_account / ai.supplier_binding / ai.available_model` 的写入与查询（历史钱包与创作记录保留外键兼容性或按空库 schema 洁净重建）。

### 3.3 统一计价模型 `TariffSpec`（`internal/gateway/pricing`）

所有能力统一抽象为单一结构体，由 `Evaluate(tariff, globalConfig, usageOrInput)` 精确使用 `math/big.Rat` 计算，避免浮点误差：

```go
type TariffKind string

const (
    TariffToken      TariffKind = "token"       // 对话、向量、图像/视频 Token
    TariffPerImage   TariffKind = "per_image"   // 按张（可选 resolution/quality 矩阵）
    TariffPerSecond  TariffKind = "per_second"  // 按秒（可选 resolution 矩阵）
    TariffPerRequest TariffKind = "per_request" // 固定按次
)

type TariffSpec struct {
    Kind              TariffKind            `json:"kind"`
    Currency          string                `json:"currency"` // "USD" | "CNY"
    UseGlobalFX       bool                  `json:"use_global_fx"`
    CustomFX          string                `json:"custom_fx,omitempty"`
    Multiplier        string                `json:"multiplier,omitempty"` // 空则继承全局 1.1
    // Token 单价（每百万 Token，字符串十进制）
    InputPerMillion      string             `json:"input_per_million,omitempty"`
    CachedInputPerMillion string            `json:"cached_input_per_million,omitempty"`
    CacheWritePerMillion string             `json:"cache_write_per_million,omitempty"`
    OutputPerMillion     string             `json:"output_per_million,omitempty"`
    Tiers                []TokenTierSpec    `json:"tiers,omitempty"` // 如 input > 272000 阶梯价
    // 媒体 / 按次单价
    BaseUnitPrice        string             `json:"base_unit_price,omitempty"`
    OptionPrices         map[string]string  `json:"option_prices,omitempty"` // 如 "1080p": "0.8"
    FreeRefImages        int                `json:"free_reference_images,omitempty"`
    RefImageUnitPrice    string             `json:"reference_image_unit_price,omitempty"`
}
```

**积分换算铁律（全站唯一公式）**：
- `fx = tariff.Currency == "USD" ? (tariff.UseGlobalFX ? global.USDToCNYRate : tariff.CustomFX) : 1`
- `mult = tariff.Multiplier != "" ? tariff.Multiplier : global.DefaultSaleMultiplier`
- `saleMicros = ceil(rawBaseAmount × fx × mult × 1_000_000)`
- `credits = ceil(saleMicros / 100_000)`（即 `1 积分 = 0.1 元`）

### 3.4 Quote → Hold → Settle 同源闭环

1. **消费前报价（`POST /api/ai/quote`）**：
   - 输入：`model_code` + 参数（媒体分辨率/时长/张数，或对话预估输入字符数）。
   - 输出：`{ model_code, currency: "CNY", sale_micros, credits, display_unit_summary, deterministic: bool }`。
   - 前端创作按钮直接显示 `credits`；对话模型选择器直接显示 `display_unit_summary`（如 `输入 88 / 输出 352 积分 (1M)`）。
2. **执行前冻结（Hold）**：
   - 确定性媒体任务按 `Quote.credits` 精确冻结；动态对话任务按 `输入 Token 估算 + 保守输出预留` 冻结。
3. **完成后结算（Settle）**：
   - 拿到上游真实 `usage`（或媒体实际交付结果）后，按当前 `TariffEngine` 算出 `sale_micros` 与 `charged_credits`，从 `ai.hold` 核销并秒退多余冻结；若上游未发送即失败，100% 释放冻结。

---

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

严格遵守 [DESIGN.md §管理表格](../../../../DESIGN.md#管理表格) 与 shadcn/ui 官方组件规范：

1. **顶部导航（3 个主 Tab + 1 个全局基准入口）**
   - 主页签：`供应商与号池` | `模型与路由` | `请求与用量`
   - 工具栏右侧增加「计费基准」按钮（展示摘要 `1:10 积分 · $1=¥8 · 1.1x`），点击打开 `shadcn Dialog` 修改全局汇率与默认倍率。
2. **「添加供应商」精简向导（一键填 Key 即用）**
   - 选预设厂商 → 输入 API Key（Base URL 默认折叠）→ 点「验证并接入」→ 秒级返回鉴权结果与自动上架的模型清单，**彻底移除后续强制弹出的 `ChannelPricingReview` 核价拦截窗**。
3. **「模型与路由」列表（消除状态冲突与控件重复）**
   - 列定义：`模型（品牌图标 + 名称 + code）` | `能力` | `路由线路（主备渠道摘要）` | `积分售价（直接展示积分单价）` | `状态（启用 Switch + 运行态 Badge）` | `操作（单个图标按钮）`
   - **状态语义统一**：
     - `Switch` 仅控制管理员上下架意愿；若模型缺少有效线路或未配置有效定价，`Switch` 置为 `disabled` 并通过 Tooltip 明确说明原因。
     - 运行态 `Badge` 明确区分：`已生效`、`待定价`、`无有效线路`、`已停用`。
   - **操作列**：改为单个 `SlidersHorizontal` 图标按钮（`variant="ghost" size="icon"`，带 `aria-label="配置路由与定价"` 和 Tooltip），点击打开 `shadcn Dialog`。
4. **「路由与定价」配置弹窗（无重复 Switch、名副其实）**
   - 顶部仅保留模型标识与展示名称编辑，**彻底移除重复的「全局启用」`Switch`**。
   - 正文使用官方 `shadcn Tabs` 分为两个标签页：
     - **Tab 1 · 路由与号池**：展示所有绑定线路卡片，支持编辑优先级（主/备）、同级权重、单线路独立 `Switch`、查看所属渠道健康度与号池 Key 数量，并提供单线路「测活」图标按钮（Sonner 提示耗时与状态）。
     - **Tab 2 · 定价与积分**：顶部提示继承的全局基准（附快捷修改入口）；提供 4 种模式切换（目录倍率 / 自定义单价 / 上游透传 / 免费），修改倍率（默认 `1.1`）或单价时**实时预览采购成本、平台售价与对应积分**；费用模拟器折叠收起（`Collapsible`）。
   - 底部统一为单一主按钮「保存并生效」，操作反馈统一走根级 `Sonner`。

---

## 6. 历史遗留清理清单

以下旧代码与双轨逻辑在重构过程中**必须物理清除**，禁止保留降级开关或兼容分支：

- **前端清理**：
  - `frontend/src/components/ai-service/direct-text-review.tsx`
  - `frontend/src/components/ai-service/media-pricing-review.tsx`
  - `frontend/src/components/ai-service/custom-catalog-tariff-form.tsx`
  - `frontend/src/components/ai-service/channel-pricing-review.tsx`
  - `gateway-labels.ts` 中的 `releaseManaged()` 函数及所有调用分支
- **后端清理**：
  - `backend/internal/app/aigateway/onboarding.go` 及重型冻结探测上架路径
  - `backend/internal/execution/gateway/domain/quick_onboarding.go` 与旧 `DirectTextPreview/Confirm` 核价接口
  - `ai.logical_model` 对旧 `ai.model` / `ai.route` 的双轨同步桥接代码
