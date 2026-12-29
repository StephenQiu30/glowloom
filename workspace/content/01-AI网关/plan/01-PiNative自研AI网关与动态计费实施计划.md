# Pi-Native 自研 AI 网关与动态计费实施计划

[独立网关迁移与验收](../plan/02-独立AI网关迁移与验收计划.md)承接独立服务、组件验证、逐次授权和切换演练。本文继续维护目录、核价与计费交付，原验收结果不代表新增路径已通过。

2026-12-24 · 完整重构实施计划。主 PRD 为[PRD45](../prd/01-PiNative自研AI网关与动态计费.md#aigw-ac)，技术设计见[设计60](../design/01-PiNative自研AI网关与动态计费架构设计.md)，需求来源为[需求41](../requirement/01-PiNative自研AI网关与动态计费重构需求.md)。

## 1. 交付目标与来源 PRD

按主 PRD 的 AC-AIGW-01 至 08 验收。先建官方来源证据，再切换接入与报价，最后退役重复数据。

## 2. 前置条件与依赖

保留原数据库和账本，使用隔离库、无密钥公开价目及模拟目录。准备可回放样本、历史发布和测试钱包。上线前复核数据权限和合同适用范围。

<a id="aigw-tasks"></a>

## 3. 分阶段任务、顺序与交付物

| 任务 | 交付与退出条件 | 验收 |
| --- | --- | --- |
| T-AIGW-01 | 核对存量模型、上游版本与生效价，确认计费基准、证据权限及回退点 | AC-AIGW-01 |
| T-AIGW-02 | 三家公开价目定时同步、精确匹配、差异预览、事务追加；重复、缺档和来源失败不污染生效价 | AC-AIGW-02 |
| T-AIGW-03 | 凭据发现与计费解耦，保留多线路调度、验证和限流，预览确认复用发布服务 | AC-AIGW-03、AC-AIGW-04 |
| T-AIGW-04 | 移除内置价格和 Pi 采购价回退。比对迁移结果后再退役初始化价格，保留历史快照 | AC-AIGW-08 |
| T-AIGW-05 | 管理端选模、差异、试算、确认、异常恢复与批量操作，验证手机与桌面 | AC-AIGW-06 |
| T-AIGW-06 | 对话、画布、工作室报价与冻结核销联调，核对成本、销售和请求统计 | AC-AIGW-05、AC-AIGW-07 |

<a id="aigw-verify"></a>

## 4. 验证步骤、通过条件与证据记录

按来源保存脱敏样本。覆盖方舟参考视频及无参考、图片像素边界、DeepSeek 峰谷与缓存、OpenAI 上下文边界与图像模态。检查同名跨渠道、页面改版、超时、并发重放、审核期间调价和旧单核销。分别记录公开文档读取、离线回放、隔离库、浏览器和真实账单证据。测试通过仅代表相应样本，不推断生产覆盖。

## 5. 交付检查与风险控制

- **高风险点 1（账本安全）**：严禁修改 `ai.account / ai.hold / ai.money_event` 既有守恒约束与 `MicrosPerCredit = 100_000` 常量；所有动态结算仍通过既有的原子核销/释放事务落账。
- **高风险点 2（已结算账单不可变）**：历史请求在结算时已将实际 `sale_micros / purchase_micros / margin_micros / charged_credits` 写入台账，管理员调整全局汇率或模型倍率只影响新请求，绝不改写历史账单。


## 6. 同步任务与首批验收范围

在 backend 目录下运行 `go run ./cmd/glowloom catalog-sync`。通过密钥管理注入专用的 `GLOWLOOM_CATALOG_DSN`。数据库须已包含 `catalog.import_official_tariff` 和审核过的能力资料。存量库只增量安装该函数及其权限，不重放建库脚本。默认函数按调用者权限执行。日常本地库采用专用 NOLOGIN 函数所有者和固定 pg_catalog 搜索路径。仅该所有者可读取目录、锁定模型行及追加证据、修订、费率与能力快照。同步登录账号仅可连接数据库、使用 catalog 模式和执行导入函数，不授予凭据、发布或账本权限。

- 默认在事务内预演并回滚。核对输出的供应商、模型和变更数量后，`-apply` 追加待核价数据，`-apply -interval 24h` 首次立即执行并按日轮询。停止进程即可暂停。按供应商独立提交，单次运行遇到失败返回非零。页面结构异常时保留原价，检查日志与人工复核后再恢复。
- 方舟覆盖 Seedance 2.0、Fast、Mini、2.5、2.5 Flash、2.6 和 Seedream 5.0 Pro、5.0 Flash、5.5。DeepSeek 直连覆盖 Flash、V4 Pro。OpenAI 覆盖 GPT-6 Luna、GPT-6.2 Sol 的标准短长上下文和 30 分钟缓存写入。公开价目只更新已审核规格的费率，分辨率、最低用量、计费时段、模式和供应商身份仍由能力资料约束。
- 首次导入建立带摘要的同步证据。重跑相同费率不新增版本。后台选择模型、路由和「模型定价」，检查费率、汇率、倍率和样例积分，明确按公示价采购后再确认发布。合同价未核对时停止发布。已发布价格不随同步自动改变。
- GPT Image 2.6 Flare 和 Sunburst 分开保存文本输入、图像输入、两类缓存和图像输出费率。当前文生图仅按非缓存文本输入及图像输出计费，拒绝含图像输入或缓存的回执进入普通核销。暂不纳入方舟托管的 DeepSeek、音频及限时促销。不得将历史单价当作新同步证据。后续需补充计量维度、合同差异审核和变价通知，再逐步退役存量初始化快照。
- 回归时使用新建隔离库。设置 `GLOWLOOM_TEST_AI_REBUILD_DSN`，以 `GLOWLOOM_PRICE_FIXTURES` 指向包含 ark、cn、openai 三个公开 HTML 样本的目录，运行 `go test -count=1 ./internal/gateway/catalog/official`。随后验证核价签名、过期、发布、创作报价和账本。禁止使用生产钱包或真实生成。


### 本地容器运行

在仓库根目录构建 `docker compose build backend`，通过本地未跟踪的环境文件提供受限的 `GLOWLOOM_CATALOG_DSN`。先用 `docker compose --profile catalog run --rm --no-deps catalog-sync -interval 0` 预演。核对后用 `docker compose --profile catalog up -d --no-deps catalog-sync` 启动。使用 `docker compose --profile catalog logs --tail 30 catalog-sync` 检查三家处理数量及错误，使用 `docker compose --profile catalog stop catalog-sync` 暂停。仅启动同步服务不会发布模型。
