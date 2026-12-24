# Kafka 主题部署与切换

业务事件使用 `glowloom.<领域>.<事件>`，请求日志使用 `glowloom.<环境>.diagnostics`。新环境直接创建现行主题并配置读写权限。

## 已有环境切换

1. 核对环境实际使用的主题。例如，`glowloom.audit.recorded.v1` 对应 `glowloom.audit.recorded`，`glowloom.<环境>.diagnostics.v1` 对应 `glowloom.<环境>.diagnostics`。对照各领域的发布与订阅，预建对应的新主题，沿用分区数、复制、保留策略和所需 ACL。新主题从空分区开始；消费组位点按主题和分区独立记录。
2. 暂停接收产生消息的新业务，保留旧 Relay 和消费者，直至 Outbox 待发与租约归零、各实际订阅组逐分区追平。先处置待重放的业务死信与 Kafka 死信，核对在途计费、项目复制和凭据检测的业务回执，并确认在途检测工作已收尾。再停止旧进程，复核末尾位点。若无法收敛，恢复旧链路处理积压。
3. 存量库由管理员先备份，再按 `backend/db/schema.sql` 离线更新产生或校验主题的钱包函数及凭据检测回执索引。在同一事务中按核定的新旧名称逐项同步 `infra.outbox` 和 `infra.outbox_dead_letter` 的 `topic` 与 `payload.event_type`，覆盖已发布且仍会被业务重读的记录。只改信封类型与路由一致的行；遇到不一致先核对原始消息。核对每项行数、事件 ID、分区键、投递状态、消费去重标记及计费回执后提交。
4. 一起切换生产者、Relay 与消费者，验证一次项目变更、审计及计费重放后开放写入。旧主题保留到既有保留期；新主题独立提交位点。需要回退时先停写、排空新链路，再按相同映射反向恢复库内名称和函数，切回旧进程；保留两侧真实位点与业务回执。

对每一对已核对的主题，管理员可在同一离线事务中执行以下两项更新，`old_topic` 和 `new_topic` 为 psql 参数。即使旧主题的积压已归零，也要转换库内留存的信封，以便结算和死信按原事件 ID 重放。

```sql
UPDATE infra.outbox
SET topic = :'new_topic', payload = jsonb_set(payload, '{event_type}', to_jsonb(:'new_topic'::text))
WHERE topic = :'old_topic' AND payload->>'event_type' = topic;

UPDATE infra.outbox_dead_letter
SET topic = :'new_topic', payload = jsonb_set(payload, '{event_type}', to_jsonb(:'new_topic'::text))
WHERE topic = :'old_topic' AND payload->>'event_type' = topic;
```

## 日志采集

已有 Vector 或 Logflare 采集的环境先停止向旧通道写入，等消费者处理完积压，保留日志库。Go 与 Next 同步配置 `GLOWLOOM_LOG_MODE=kafka` 和相同的 `GLOWLOOM_LOG_INGEST_TOKEN`。用同一个请求号在管理后台核对两个来源。回退时可将采集设为 `off`，保留数据库、主题和消费位点。
