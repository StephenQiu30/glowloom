# Glowloom 日志服务

管理入口为 `/admin/logs`。在一次失败请求的响应头复制 `X-Request-Id`，打开日志中心输入编号，可以对照 Web/BFF 和 Go API 的状态与耗时，继续按任务号、尝试号或 Trace ID 调查。只有获得授权的人员可看对应范围的事件。原始日志写入独立 PostgreSQL 数据库。Go 从该库的受限视图异步更新业务库内七天的排障索引，管理端沿用业务授权、快照分页和审计。

## 首次启用

以下命令从仓库根目录执行。需要 Docker Compose v2、Python 3.9+、psql 和一套 PostgreSQL。每个环境使用独立的日志库和一对来源。两套数据库可以共用实例，共用的 CPU、磁盘、WAL 和备份吞吐仍须计入容量。

1. 由 DBA 创建专用日志库，例如 `glowloom_log`，设置专用所有者。另建只读角色 `glowloom_log_reader` 和供 Go 使用的登录账号，授予该角色成员资格及该库的 CONNECT。所有者需能管理该库的 public 元数据和 log_data 事件表，并作为初始化和定时清理的执行身份。Go 读账号只获得 glowloom_read 的 USAGE 及 events 的 SELECT。限制这两个账号的数据库网络访问与连接数。单独为业务库按 `backend/db/schema.sql` 核对游标表与业务角色授权，存量业务库由 DBA 离线比对后应用差异。
2. 创建部署配置。把元数据 DSN 和事件 DSN 指向同一专用日志库的容器可访问地址，事件 schema 固定为 `log_data`。管理令牌可用 32 随机字节的十六进制串，Phoenix 密钥可用 64 随机字节的十六进制串，数据库加密密钥为 32 随机字节的 Base64。加密密钥随备份妥善保存。Docker socket 挂载只允许在受信节点运行，挂载标志 ro 不能限制 Docker API 权限。

   ```sh
   install -d -m 700 .local/observability
   install -m 600 deploy/observability/stack.env.example .local/observability/stack.env
   ```

3. 在当前 shell 通过 libpq 的 PGHOST、PGPORT、PGUSER、PGDATABASE 与 PGPASSFILE 配置宿主机到同一日志库的访问。也可以指定 PGSERVICE。在密钥管理器中注入与部署配置一致的 LOGFLARE_PRIVATE_ACCESS_TOKEN 供 bind 使用。只由一个部署任务执行来源初始化。

   ```sh
   logs() { docker compose --env-file .local/observability/stack.env -f docker-compose.logs.yml "$@"; }
   python3 deploy/observability/provision.py prepare
   logs up -d --wait logflare
   python3 deploy/observability/provision.py bind
   logs up -d vector
   ```

   自定义管理端口时将 `--origin http://127.0.0.1:端口` 传给 bind。绑定会用每个来源自己的凭据发送测试事件，等到真实入库后再安装只读视图。来源名和 UUID 重复初始化时复用。生成的 `.local/observability/vector.env` 权限为 0600。轮换写入令牌后重建 Vector，核验探针并撤销旧令牌。升级 Logflare 前先在数据库副本上验证绑定、原表列、只读视图、重投和清理。

4. 在业务 Go 与 Next 服务配置 `GLOWLOOM_LOG_MODE=vector`。仅 Go 需要 `GLOWLOOM_LOG_READ_DSN`，使用只读登录账号，连接池上限为每个 API 实例 2。只在接入指标抓取时设置服务端 `GLOWLOOM_METRICS_TOKEN`，至少 32 字节。按通常方式加载这次业务配置。此后 Vector、Logflare 可独立启停。原始容器日志使用 Docker 支持读取的日志驱动，为 backend/frontend 的输出配置轮转与磁盘配额，按峰值留足覆盖所需恢复窗口的空间。

5. 在 `/admin/logs` 的「采集覆盖」确认两个来源都有新的检查时间。每 15 秒送一条探针，表示从 Vector 到 Go 索引的通路可用。另实际发起一次经过 BFF 的业务请求，用同一请求号检查两个来源，以验证应用确实正在输出。查看来源最新检查与最新事件可区分空闲服务和下游中断。

### PostgreSQL 逻辑复制权限

固定版本的 Logflare 使用 `logflare_pub` 和临时逻辑复制槽更新元数据缓存。数据库实例需要 `wal_level=logical` 和可用的逻辑复制连接、槽位。打开这个实例参数通常涉及 PostgreSQL 重启；对共享实例先由 DBA 核对现有设置和变更窗口。

建议用 `LOGFLARE_CACHE_BUSTER_DB_URL` 单独提供缓存订阅登录账号。该账号需要 LOGIN、REPLICATION、日志库的 CONNECT，以及发布表的 USAGE 和 SELECT。Logflare 首次创建发布后，DBA 可用 `pg_publication_tables` 核对 `logflare_pub` 的具体表清单并授权。通过数据库访问规则限制该账号只能从日志节点连接专用日志库，拒绝物理复制和其他库的连接。元数据所有者和 Go 读账号均可保持无 REPLICATION 权限。若复用具备这些权限的日志专属账号，可留空独立订阅 DSN。

验收时在 `pg_replication_slots` 核对日志库有 active 的 temporary 槽，同时观察 WAL 保留量。仅访问 Logflare 的 `/health` 无法检出订阅账号权限错误。

## 监控与留存

- Go 指标为内网 `GET /internal/metrics`，通过 Authorization Bearer 认证。复用已有的 Prometheus 兼容采集器，使用独立的凭据文件配置抓取。延迟直方图按路由模板和 HTTP 状态类别聚合。抓取目标须按环境区分 job；常规 up 告警监控 Go 进程本身。
- 将 `deploy/observability/alerts.yaml` 加入已有 Prometheus 的 rule_files。采集失联、持续积压和读取拒收独立告警。Vector 内网 `vector:9598/metrics` 提供 buffer、component 错误和丢弃计数。Vector 的过滤丢弃包含主动排除的普通容器输出，排查时按组件区分。告警通知渠道由部署侧配置。
- Go 每分钟分批清理业务排障索引（包括停采期间）。原始事件仅清理已登记的两个来源表，每表每事务最多五千行。部署时用日志库维护身份设置定时任务，例如以下 crontab。PGSERVICE 使用运维账号的 pg_service.conf 和受限 pgpass，替换仓库绝对路径。检查退出状态、日志库体积和磁盘告警。七天按数据库写入时间清理原始记录，按事件发生时间限制管理检索。审计、业务事实和备份有各自的保留策略。

  ```cron
  12 * * * * cd /srv/glowloom && PGSERVICE=glowloom-log-maint python3 deploy/observability/provision.py prune
  ```

## 中断、补采与回退

- 两个来源各使用约 256 MiB 的磁盘缓冲。Vector 写入阻塞时暂停读取，应用请求线程独立运行。Go 输出队列有界，BFF 遇到 stdout 背压时跳过后续事件；下次成功输出携带已知丢弃数。进程退出与本地轮转可能造成无法精确计数的缺口。
- Logflare 的 HTTP 成功早于 PostgreSQL 提交。故障时记录来源、最后可查时间和容器日志仍可读取的起点。对仍保留在容器输出中的窗口运行下列补采命令。时间使用有时区的 ISO 8601，窗口在最近七天内。补采使用独立 Vector 的 stdin、同一套路由和凭据；重复事件保留原 event_id，索引仅纳入一次。核对管理页原请求号、业务回执和来源水位后再关闭事故。

  ```sh
  python3 deploy/observability/replay.py backend --since "$FROM" --until "$TO"
  python3 deploy/observability/replay.py frontend --since "$FROM" --until "$TO"
  ```

- 若业务项目名、日志网络、凭据路径不同，分别传 `--project`、`--network`、`--vector-env`。提前保留待重放容器，执行 docker rm 后该容器的输出通常也随之消失。Vector 只上传专用诊断 JSON 的允许字段。
- 计划停采先记录固定查询窗口并检查缓冲和最终水位，然后依次执行 `logs stop vector` 和 `logs stop logflare`，保留卷。业务仍配置为 vector 时，探针超时后页面显示需核查。计划长期关闭，将业务配置置为 off 并重新加载，页面显示已停用，历史按保留期可读。改回 legacy 并提供已有服务端 ingest 令牌可恢复原入口。按来源记录切换窗口，避免两个入口同时采集同一请求。
- 数据库恢复、来源替换或事务编号回退时，先停止该来源的索引读取。DBA 核对来源 UUID 和受影响区间后，仅重置业务库对应环境和来源的 logflare_cursor，再恢复读取。保留的事件按业务身份去重。从同一快照还原原库与加密密钥，核实读视图也指向预期来源。

版本、产品验收与试点证据见[实施计划](../../workspace/content/plan/46-管理后台日志服务中心实施计划.md)。
