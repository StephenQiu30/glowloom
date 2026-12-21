# 重建后的 AI 网关验证

本目录验证新 `ai` 事实、官方 SDK 原生协议与现有 Go Execution/Media 组合；不读取旧 AI 钱包作为兜底，也不调用真实付费供应商。

只在独立测试库离线执行 `backend/db/schema.sql` 和 `backend/db/data.sql` 后运行：

```sh
GLOWLOOM_TEST_AI_REBUILD_DSN='host=/tmp dbname=glowloom_ai_rebuild_20261117 sslmode=disable' go test -race -count=1 ./tests/aigateway
```

命令工作目录为 `backend`。测试库名是示例；不得对已有业务库直接重放空库 SQL。测试生成独立用户、空间、模型、凭据和任务；目录不包含数据库迁移器。无此环境变量时，PostgreSQL 集成用例会跳过，纯计价与协议用例仍运行。媒体验证需要可执行的 FFmpeg/ffprobe，使用真实 PNG/MP3/波形和隔离对象 SDK。

覆盖：Chat Completions、Responses、Messages 的非流式/SSE/工具调用；缺失用量、半截 SSE、错误模型、零重试；并发预算与冻结、重复结算、原凭据恢复、未知结果对账；工作台、Agent、媒体交付、语音、本地转写、SDK 原报价重放、历史与作品投影。正式采购对账、真实第三方模型质量和生产部署需要单独验收。

视频计费专项可追加 `-run 'TestVideoToken'`。测试走真实创作报价、确认、任务轮询、可播放 MP4 归档和 PostgreSQL 积分账本。方舟 HTTP 响应和对象读写使用隔离夹具，覆盖预计积分、确认上限、交付后结算、实际用量超限、缺用量后原单对账及明确失败释放。

MVP 保持现有 Go 业务进程及 Execution worker 的共享业务事务装配，网关 HTTP 接入由应用代理到 Execution。资金路径不经过 Kafka credit 消费者。测试额外验证 `glowloom_app` 当前业务角色的完整准入/结算权限；独立 owner 角色的跨服务授权协议不在本轮部署范围，不能将本轮验证当作微服务完全隔离验收。

## 已发布文本、Pi 和媒体的跨进程验证

从仓库根目录准备 Agent 依赖和 Prisma 客户端，使用下列命令编译并联调。先给独立 PostgreSQL 18 集群准备运行角色，再用空数据库加载 `backend/db/schema.sql`、`backend/db/data.sql`。每次重跑全套网关测试使用新的空库，避免上次已启用的预设影响初始目录断言。

| 变量 | 取值 |
| --- | --- |
| `GLOWLOOM_TEST_AI_REBUILD_DSN` | 只指向隔离测试库。测试使用建库角色写入合成审核资料，并通过 `SET ROLE` 验证 `glowloom_app` 权限 |
| `GLOWLOOM_TEST_TEXT_AGENT_DATABASE_URL` | 同一库的 PostgreSQL URL，主机为 `127.0.0.1`，用户名为 `glowloom_agent`。未配置时跨进程用例跳过 |
| `GLOWLOOM_TEST_GATEWAY_REDIS_URL` | 独立 Redis 的 URL，主机为 `127.0.0.1`。启用跨进程用例后必须提供 |

```sh
(cd agent && pnpm exec tsc -p tsconfig.build.json)
(cd backend && go test -race -count=1 -v ./tests/aigateway -run '^Test(TextRelease|PiRelease|PiDispatch|MediaRelease|ReleasedSeedance|ReleasedSeedream|ReleasedMediaReceipt|Capture)')
```

`TestTextReleaseCrossProcess` 启动临时 NestJS gRPC 服务。Go 以正式授权、冻结、派发、回执、结算和后台确认流程执行普通与流式各一单。真实 SDK 在测试进程内只允许将预期的官方 URL 改送本机 HTTP 夹具。每单重放一次，上游共收到两次请求。随后耗尽共享分钟限额，两笔被拒绝的请求均全额解冻，上游调用次数不变。缺失或矛盾的用量、调价、并发、撤权和三处写失败由同组用例覆盖。

`TestPiReleaseCrossProcess` 从 Pi 进入 `ResolveDispatchPlan`，普通、流式、带工具调用及带模拟工具结果的四步均经 Go 独立准入。每步预占 7、核销 2、释放 5。网关回报后模拟确认丢失并补报，验证单次采购和结算。`TestMediaReleaseCrossProcess` 经创作入口和 `GenerateMedia` 验证图片与视频。视频受理后丢失 RPC 响应只允许 `GetMediaTask` 查询原派发，之后沿原任务轮询。单项审批用 `TestMediaReleaseSingleApprovalRequiresOriginalCap` 核对原报价和展示明细。媒体用例中的 `agent-batch` 从 Agent 报价和批准进入两笔视频，核对预占、逐项授权上限、余额不足后的补扣、事务回滚和并发核销。归档使用 FFmpeg、ffprobe 和隔离对象读写。用量由模拟 HTTP 提供，覆盖少用释放、授权内补扣、预算不足、超限与失败采购。另用 `TestMediaReleaseCrossProcessSendEvidence` 验证发送前拒绝和发送后未知的不同资金结果。

跨进程用例的 `checkLedger` 从数据库独立复核资金和计价。先按请求核对 `ai.money_event` 的预占、补扣、实扣和释放，再按原版本将采购与销售的原币明细分别汇总并折算为人民币微元。原回执标明采购待核时，按请求号和尝试号读取后续对账凭证。只有已核销的销售金额才与用户扣款比较，超出授权的金额单独核对。

### 从目录到发布

空库只含官方参考，未包含真实账号或通过验证的线路。测试创建的临时规格、凭据、汇率和倍率不用于运营。启用新单前须逐项取得实际证据。

1. 管理员配置渠道、型号、凭据与共享配额组。核对 `catalog.upstream_revision` 对应的端点、地区、精确标识、响应快照、处理档和下线日期。
2. 在受控的离线审核流程，由配置维护者写入 `ai.mode_spec`、`ai.route_verification`、采购和销售两份 `ai.tariff_version` 及各自完整的 `ai.tariff_item`。文本按普通输入、缓存输入和输出三项审核。媒体按对应 `catalog.media_profile` 的全部档位审核，限定 `approved_modes`，补扣额度 `max_supplement_credits` 默认为零。保留验证凭证、审核引用、有效期、原币与汇率。业务角色对审核资料只有读取权限。
3. 管理员调用 `POST /api/ai/admin/model-releases`（原 `text-releases` 入口仅限文本），提交 `model_id`、`verification_id`、`sale_version_id`、`purchase_version_id`。换版时携带当前 `previous_id`。条件不符时整笔回滚。下线使用模型停用开关，保留在途单的原发布和历史凭证。
4. 通过 `POST /api/ai/grants` 限定模型、期限和总预算。持有者以同一授权、`Idempotency-Key` 和请求体先访问 `POST /api/ai/chat/completions/quote`，再调用 `POST /api/ai/chat/completions`。有预算的 SDK 也可直接调用。报价过期或版本变更须重新报价并使用新键。请求已发送而结果不明时，只查原单和对账。

从公开 SDK 的 `X-Glowloom-Request-Id`，或创作与 Pi 对应的原请求 ID，核对 `ai.request.id = ai.quote_snapshot.request_id = ai.hold.request_id = agent.gateway_dispatches.id = agent.gateway_dispatches.freeze_id`。Pi 保留独立的业务 `request_id`。按 `ai.money_event.request_id` 核对预占、实扣和释放。已派发的审核单用同一尝试 ID 关联 `ai.attempt`、`agent.gateway_attempts`、`ai.usage_fact` 和 `ai.charge_line`，按原上游凭证复核。只有明确未发送的失败可以没有技术尝试。
