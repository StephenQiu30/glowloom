# Pi-Native 自研 AI 网关与动态计费实施计划

2026-12-24 · 完整重构实施计划。主 PRD 为[PRD45](../prd/45-PiNative自研AI网关与动态计费.md#aigw-ac)，技术设计见[设计60](../design/60-PiNative自研AI网关与动态计费架构设计.md)，需求来源为[需求41](../requirement/41-PiNative自研AI网关与动态计费重构需求.md)。

## 1. 交付目标与来源 PRD

彻底收口 Glowloom 双轨 AI 网关历史遗留，交付基于 **Pi-Native（`@earendil-works/pi-ai`）+ Go 账本/路由/号池** 的自研商业化 AI 网关，满足 `AC-AIGW-01～08`：

- 填一个 API Key 即可秒级验证、自动匹配目录与官方价、套用全局基准（`1 积分 = 0.1 元`、`1 USD = 8 CNY`、默认倍率 `1.1`）直接生效。
- 逻辑模型统一对外售价（无版本化状态负担），彻底解耦多渠道路由与多 Key 号池调度。
- 消费前精准展示积分，Quote / Hold / Settle 三步同源零错账，请求台账完整核算成本与毛利。
- 管理后台严格遵循 `DESIGN.md`（Icon 按钮、去重 Switch、清晰状态矩阵、路由与定价双 Tab 弹窗）。

## 2. 前置条件与依赖

| 项目 | 责任范围 | 开工输入与判定 |
| --- | --- | --- |
| 账本基准确认 | 产品 & 后端 | 确认 `1 积分 = 0.1 元`（`MicrosPerCredit = 100_000`）不可变；默认全局 `usd_to_cny_rate = 8.00`、`default_sale_multiplier = 1.1`。 |
| Pi-Native 运行时与目录基座 | Agent 服务 | 直接在 `agent/src/modules/gateway/` 原生读取 `@earendil-works/pi-ai` 目录、执行轻量探测/Smoke Test 与全能力路由转发，无需向 Go 拷贝静态 JSON。 |
| 数据库变更策略 | 后端 | 直接演进 `backend/db/schema/28-ai.sql` 并同步本地开发库迁移脚本；不保留旧版单线路核价表的双轨兼容包袱。 |
| UI 规范基线 | 前端 | 遵循 `DESIGN.md §管理表格`，全部复用 shadcn/ui 官方组件与根级 Sonner 提示。 |

<a id="aigw-tasks"></a>

## 3. 分阶段任务、顺序与交付物

| 任务 | 前置、动作与涉及模块 | 可检查的交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| `T-AIGW-01` 全局计费基准与数据库演进 | 更新 `backend/db/schema/28-ai.sql`：新增 `ai.gateway_billing_config`（默认 `1:8`、`1.1`），扩展 `ai.logical_model`（`sale_tariff_json / sale_multiplier / pricing_ready`）与 `ai.gateway_request`（`sale_micros / purchase_micros / margin_micros / usage_summary_json`）；提供全局基准读写 API。 | Schema 初始化通过；`GET/PUT /api/admin/ai-gateway/billing-config` 鉴权与持久化单测通过。 | `AC-AIGW-01` |
| `T-AIGW-02` 统一动态计价引擎与 Agent 原生 Pi-AI 目录服务 | 依赖 `T-AIGW-01`。在 Go 新建 `internal/gateway/pricing` 包实现 `TariffEngine`（支持 Token 含缓存与长上下文阶梯、按张、按秒、按次、上游透传与免费模式，使用 `big.Rat` 精确算 micros 与积分）；在 Agent `GatewayModule` 新增 `PiCatalogService` 与内部控制路由，直接原生暴露 `@earendil-works/pi-ai` 40+ 厂商模型目录与阶梯官方价。 | Go 计价引擎单测（5 类能力 × 4 种模式）与 Agent Pi-AI 目录单测 100% 通过。 | `AC-AIGW-01`、`AC-AIGW-04`、`AC-AIGW-05` |
| `T-AIGW-03` 一键填 Key 接入、轻量验证与 Agent 路由号池贯通 | 依赖 `T-AIGW-02`。在 Agent 实现轻量鉴权探测（`probeProvider`）与单线路 `smokeTestRoute`，并增强 `RouteSelectorService` 支持优先级 + 权重调度与冷却状态查询；在 Go 实现 `quick-connect`（只填 API Key → 调 Agent 鉴权并匹配 Pi-AI 目录 → 自动套用全局 `1:8` 与 `1.1` 生效上架）、`Quote` 接口与统一 `SettleDispatch` 毛利核算。 | 模拟上游 401/404/429/500 集成测试验证多 Key 切号与主备 Failover 全部生效；`Quote → Hold → Settle` 同快照对账零误差。 | `AC-AIGW-02`、`AC-AIGW-03`、`AC-AIGW-05` |
| `T-AIGW-04` 清理后端双轨旧代码 | 依赖 `T-AIGW-03`。移除后端 `onboarding.go` 重型异步冻结探测上架、`quick_onboarding.go`、旧 `DirectTextPreview/Confirm` 核价端点及 `ai.logical_model` 对旧 `ai.model / ai.route` 的双轨同步桥接。 | `go test ./...` 全绿，静态扫描无旧核价上架路径残留。 | `AC-AIGW-08` |
| `T-AIGW-05` 管理后台 UI 重构与旧组件清退 | 依赖 `T-AIGW-01`、`T-AIGW-03`。更新 `frontend/src/api/aiGateway.ts`；新增全局「计费基准」弹窗；重构「添加供应商」为一键填 Key 接入；重构「模型与路由」表格（Icon 按钮 + 清晰状态矩阵 + 积分售价直显）；重写「路由与定价」Dialog（移除重复 Switch，拆为「路由与号池」「定价与积分」双 Tab，统一「保存并生效」）；物理删除 `releaseManaged` 与 4 个旧核价组件。 | 前端 `typecheck / lint / build / unit test` 全绿；桌面与窄屏交互符合 `DESIGN.md`。 | `AC-AIGW-01`、`AC-AIGW-02`、`AC-AIGW-04`、`AC-AIGW-06`、`AC-AIGW-08` |
| `T-AIGW-06` 请求毛利看板、创作页 Quote 联调与端到端验收 | 依赖 `T-AIGW-03`、`T-AIGW-05`。补齐「请求与用量」收入/成本/毛利聚合看板与明细筛选；用户端创作页（对话/画图/视频）接入统一 `Quote` 展示精确积分；执行全链路回归与真实浏览器验收。 | `AC-AIGW-01～08` 全部有可复现测试证据并记录在本计划 §4。 | `AC-AIGW-05`、`AC-AIGW-07`、`AC-AIGW-08` |

<a id="aigw-verify"></a>

## 4. 验证步骤、通过条件与证据记录

| 层次与关联任务 | 验证内容与通过条件 | 当前状态 |
| --- | --- | --- |
| 计价引擎单测（`T-AIGW-02`） | 覆盖 USD/CNY 转换、全局 `1:8` 与 `1.1` 倍率继承/覆写、缓存命中与 >272K 长上下文阶梯、按张/按秒/按次计费、`ceil(micros/100000)` 向上取整边界。 | 待实施 |
| 路由、号池与账本集成测试（`T-AIGW-03`） | 隔离 PostgreSQL + Redis：验证只填 Key 接入、401 冷却单 Key、429 冷却配额组自动切号、主渠道 500 自动切备用渠道、并发下 Quote/Hold/Settle/Refund 零错账。 | 待实施 |
| 前端组件与页面验收（`T-AIGW-05`、`T-AIGW-06`） | 本地 Next.js + 浏览器实测 `/admin/models`：验证全局基准修改、填 Key 接入、表格 Icon 按钮与无冲突状态、无重复 Switch 的双 Tab 弹窗、自定义单价上线 `gpt-image-2`、请求毛利看板与创作页积分展示。 | 待实施 |
| 双轨清零检查（`T-AIGW-04`、`T-AIGW-05`） | 全仓静态检查确认 `releaseManaged` 及旧核价组件已物理删除；Go + Agent + Frontend CI 质量门禁全部通过。 | 待实施 |

## 5. 交付检查与风险控制

- **高风险点 1（账本安全）**：严禁修改 `ai.account / ai.hold / ai.money_event` 既有守恒约束与 `MicrosPerCredit = 100_000` 常量；所有动态结算仍通过既有的原子核销/释放事务落账。
- **高风险点 2（已结算账单不可变）**：历史请求在结算时已将实际 `sale_micros / purchase_micros / margin_micros / charged_credits` 写入台账，管理员调整全局汇率或模型倍率只影响新请求，绝不改写历史账单。
- **高风险点 3（目录版本漂移）**：`pi-ai` 升级时通过单条命令重新生成并校验 `pi_catalog.json`，确保内置目录与运行期协议驱动版本一致。
