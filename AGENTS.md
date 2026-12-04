# AGENTS.md

本文件只记录长期稳定的 Codex 协作规则。软件规格归 Requirement，产品范围与验收归 PRD，架构归 Design。技术版本以 [PROJECT](workspace/PROJECT.md) 及实际包清单为准。

## 工作原则

1. 使用中文沟通，先给结论，再给验证证据、风险和下一步。
2. 开始前确认 Git 根目录、分支、工作区状态和实际项目文件；只处理用户明确要求的范围。
3. 优先交付可验证的最小闭环，不预建未来目录、兼容层、微服务或抽象层。
4. 调研结论区分公开事实、合理推断和待确认事项；时效性信息优先核验官方或一手来源。
5. 破坏性操作必须有明确授权和精确目标；保留用户已有修改，不擅自回滚、覆盖或清理。
6. 不读取、打印、提交或复制无关凭据、`.env`、本地数据和生成产物。

## 设计与实现

1. 文档按 **Requirement → Design → PRD → Plan** 组织。新建或整理文档时采用[模板导航](workspace/content/templates/00-模板导航.md)中的必备章节和顺序，专项内容按主题补充。
   - [Requirement](workspace/content/templates/06-需求分析与软件需求规格模板.md) 写问题、证据、解决思路和对应设计，维护功能与非功能需求、外部接口、数据、约束及全生命周期的验证和变更追溯。
   - [Design](workspace/content/templates/01-设计模板.md) 写目标、约束与对应规格，覆盖场景流程、方案取舍、详细设计、异常恢复与技术验证。
   - [PRD](workspace/content/templates/07-产品需求文档模板.md) 指定一个主设计，写产品目标、用户旅程、交付范围、业务行为、产品验收与上线后验证。
   - [Plan](workspace/content/templates/08-实施计划模板.md) 指定一个主 PRD，写前置依赖、实施任务、验证步骤与证据、交付检查。涉及发布、迁移或兼容切换时写明回退。
2. 用稳定编号和章节链接串起 SRS → 设计 → 产品验收 → 任务及证据。跨领域引用所属文档。统一结构时保留原文件编号、有效确认、历史验收证据和可用链接，缺项标为待确认或待验证。BACKLOG 维护实施进度、优先级和阻塞。执行证据归 Plan，提交与构建记录归 Git 和 GitHub Actions。评审、实现、测试与发布分别记录。
3. 核心业务逻辑默认遵循 Red → Green → Refactor；无法先写测试时说明原因，并给出最接近的可执行验收。
4. 业务模块按职责组织并显式声明依赖，避免全局 `utils`、重复 DTO、重复异常体系和仅转发调用的空层。
5. 复用已接受的架构与工具链；设计发生变化时先更新事实来源，再继续实现。
6. 禁止硬编码业务数据、业务规则、配置和设计值。业务值从服务、配置或既有领域定义读取，重复文案与选项使用其所属模块的统一来源，颜色、间距、尺寸和状态样式使用共享设计令牌或组件变体。新增定义放在实际拥有该规则的模块，测试夹具和明确标识的设计示例使用独立数据源。

## 数据库与数据规范

1. `backend/db/schema.sql` 是 PostgreSQL 空库初始化的唯一入口，通过有序清单加载 `backend/db/schema/` 下的模块定义，`backend/db/data.sql` 是唯一的公共预设/种子数据文件。
2. 严禁在仓库内创建 `migrations/` 目录或增量 SQL 迁移脚本，严禁在应用服务中引入自动迁移框架或在服务启动/运行时执行任何动态 DDL 操作。服务启动绝不承担数据库结构变更职责，杜绝新服务冷启动或多实例并发启动时产生竞态、锁超时与数据/结构不一致。
3. 任何表结构、字段、索引或约束的调整，必须直接在对应 schema 模块的完整声明中维护，并通过 `backend/tests/db/schema_source_test.go` 门禁测试，确保仓库内不存在除 `schema.sql`、已登记的 schema 模块与 `data.sql` 以外的任何 SQL 文件。
4. 新环境与 CI 部署统一且仅通过 `backend/db/schema.sql` 一次性完成空库初始化，再按需导入 `backend/db/data.sql`；已有存量业务库的升级必须由管理员/DBA 在部署前基于线上实际结构与最新 `schema.sql` 的比对结果（diff）执行受控离线事务变更，核验一致后再启动新版本服务，严禁对已有业务库直接重放空库 SQL。

## Go 工程规范

1. 所有 Go 代码的编写、修改和审查必须以 [Google Go Style Guide](https://google.github.io/styleguide/go/guide) 和 [Style Decisions](https://google.github.io/styleguide/go/decisions) 为首要编码标准，按场景落实 [Best Practices](https://google.github.io/styleguide/go/best-practices)。Go 官方文档作为语言与 API 的依据，Uber Go Style Guide 作为补充；补充建议冲突时以 Google 规范为准。保持清晰、简单、简洁、可维护和一致，并遵守已接受的项目目录与架构边界。
2. 代码按业务模块组织，采用模块化整洁架构，严格保持 `adapter → application → domain` 的单向依赖，不得由内层反向依赖外层。
3. 依赖必须通过显式构造函数注入；接口由消费方按实际需要定义并保持小而专一；跨层数据使用边界明确的数据模型和显式转换。
4. 禁止照搬 Java 式全局 Controller/Service/DAO 分层，禁止使用 `Ixxx`/`Impl` 命名，禁止创建职责不明的 `utils`、`common` 等通用包。
5. 错误必须显式返回并在增加语义时进行包装，同时保留可判定的错误链；`context.Context` 必须沿调用链传递，不得以字段方式长期保存或无故替换。
6. goroutine 必须具有明确的所有权、取消机制、退出条件和等待策略，避免失控并发、泄漏和无法收敛的后台任务。
7. 日志必须采用结构化记录，包含排障所需上下文，同时不得泄露凭据、隐私数据或其他敏感信息。
8. 核心业务逻辑须有单元测试，跨边界行为须按风险补充集成测试；新增或修改 Go 代码应通过项目适用的 `gofmt`、`goimports`、`go vet`、`golangci-lint`、Race Detector 和 `govulncheck` 质量门禁，未执行、被跳过或受环境限制的检查必须如实说明。

## 前端工程规范

1. 前端代码的编写、修改和审查必须遵循 [Vercel React Best Practices](https://vercel.com/blog/introducing-react-best-practices) 与 [Next.js 官方文档](https://nextjs.org/docs/app)。使用 Vercel 插件的 `vercel:react-best-practices`、`vercel:nextjs` 技能并阅读适用规则；具体 API 以项目安装版本的文档为准。
2. 优先消除请求瀑布与过大的客户端包，再优化服务端、客户端取数和重复渲染。无依赖的异步操作并行执行；按实际依赖等待，使用合适的 Suspense 边界，避免整页被无关请求阻塞。
3. 明确 Server Component 与 Client Component 边界，只把需要交互或浏览器 API 的部分放到客户端；跨边界数据必须可序列化且最小化。浏览器 API 的访问须符合渲染生命周期，避免 hydration 不一致，服务端秘密不得进入客户端。
4. 数据请求、缓存、状态和写入遵循 [PROJECT](workspace/PROJECT.md) 已接受的工具链与业务合同；复用请求去重和失效机制，缓存明确组织/项目范围、有效期与失效条件，避免跨用户或跨项目共享私有结果。
5. 派生值直接从现有 props/state 计算，交互逻辑放在事件处理器；Effect 只用于同步外部系统并完整清理订阅、监听和异步任务。缩小状态订阅范围，高频瞬时数据按需用 ref；memo、useMemo、useCallback 须有实际收益依据。
6. 大型或低频模块按需加载，控制依赖导入与客户端序列化体积；图片、字体和脚本按适用的 Next.js 优化机制处理。性能优化须结合测量，避免仅为套用规则增加抽象或依赖。
7. 保持 TypeScript 严格类型和组件单一职责，外部数据在边界校验；复用项目组件体系及其官方语义，保证键盘操作、焦点、可访问名称与响应式布局。
8. 修改后运行 [PROJECT](workspace/PROJECT.md) 中适用的前端质量门禁，交互变化补充对应浏览器验证；代码审查须覆盖本节规则。lint、类型检查或构建通过不等于完成最佳实践审查或产品验收。

## Node.js 服务工程规范

独立 Node 24 TypeScript 服务遵循 [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)。进程入口负责配置、监听和优雅关闭，入站协议集中在 `transport/` 边界，业务逻辑按职责组织为普通 TypeScript 模块。各服务的依赖边界与门禁分别见 [Agent 规范](agent/AGENTS.md)、[Canvas 规范](canvas/AGENTS.md) 和 [Workspace 规范](workspace/AGENTS.md)。

`agent/` 服务通过受限 PostgreSQL 角色访问运行存储，使用 `Kysely` 和 `pg`。结构仍由 `backend/db/schema.sql` 加载的模块统一维护并按数据库规范离线初始化或变更，严禁运行时动态 DDL 或自动迁移。`canvas/` 与 `workspace/` 保持无数据库访问的职责边界。

## 验证与 Git

1. 验证范围与风险匹配，记录真实命令和结果；中断、跳过或缺少外部条件的验证不得报告为通过。
2. 修改前后检查 diff 和工作区，排除无关文件、secret、缓存、日志和构建产物。
3. 提交只包含当前任务文件，标题统一使用 `type(scope): 中文说明`；`type` 只允许 `test`、`docs`、`impl`、`feat`、`refactor` 或 `chore`。
4. `scope` 必须使用小写英文业务模块或工程领域名，例如 `auth`、`frontend`、`storyboard`、`docs` 或 `ci`，不得使用 `app`、`misc` 等含义不明的范围。
5. 提交标题和正文使用中文，命令、路径、代码标识符与 `Co-authored-by` 等固定格式除外；例如 `test(auth): 固定邮箱登录失败契约`、`impl(auth): 接入真实邮箱登录`。
6. 未经用户明确要求，不创建或推送分支、PR、标签，也不执行合并或发布。
7. 最终答复前运行 `git status --short`，如有遗留修改必须逐项说明。

## 交付说明

每次完成任务时简要说明：

1. 结果与关键文件。
2. 验证命令和结果。
3. 未决问题或残余风险。
4. Git 提交、工作区和发布状态。
