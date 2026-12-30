# 织光 AI 网关 · 从接入到恢复 {#gateway-review}

**织光自己提供模型 API 中转服务。** 工作室只接入织光。即使只有一条厂商直连，网关也能负责准入、选路、转发和故障处置。

- 业务应用使用网关身份和模型别名。自建推理、外部中转和号池按需接入。
- 看一次请求，先区分入口是否放行、上游是否受理、用户是否收到。[](source:magpie)
- 直接保存路由和应用限额。试算由管理员按需使用。

@answer scope="本地实现 · 2026-12-29 · S-17 为合成场景，未接入收费上游"
@meta locale=zh-CN quality_profile=showcase style=product
@source magpie title="Magpie · 路由决策回放" url=https://github.com/yetone/magpie/blob/2fbf85dfdbe0d6fe79b7dc6457fa8b86cfdde5cf/internal/gui/assets/plugins/routing/client.js#L5975-L6000
@source nest title="NestJS · ThrottlerGuard" url=https://github.com/nestjs/throttler/blob/v6.8.0/src/throttler.guard.ts
@source fastify title="Fastify · RedisStore" url=https://github.com/fastify/fastify-rate-limit/blob/v11.3.1/store/RedisStore.js
@source circuit title="Fastify · 路由熔断" url=https://github.com/fastify/fastify-circuit-breaker/blob/v4.0.4/index.js
@source opossum title="Nodeshift · Opossum" url=https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js
@source terminus title="NestJS · 就绪状态聚合" url=https://github.com/nestjs/terminus/blob/1008495fcb0d5d6fff0da65a70537c53d8c7a2c3/lib/health-check/health-check.service.ts#L49-L62
@source rate title="Go 团队 · rate.Limiter" url=https://pkg.go.dev/golang.org/x/time/rate#Limiter

## 业务应用只需接入一次 {#request}

@architecture id=journey title="S-17 · 仅开通厂商 A，虚线为后续可选线路"
| role frontend | 调用方 |
| role backend | 统一服务 |
| role cloud | 上游 |
| caller | 工作室应用 | frontend |
| entry | 织光网关 | backend |
| route | 上游调度 | backend |
| direct | 厂商直连 A | cloud |
| hosted | 自建推理 H | cloud |
| relay | 外部中转 B | cloud |
| caller > entry | text-pro | emphasis |
| entry > route | 授权范围 | emphasis |
| route > direct | 首条线路 | emphasis |
| route > hosted | 同合同备用 | dashed |
| route > relay | 按需接入 | dashed |

@steps id=replay
| from-app | 工作室应用 | 项目 P7 的 studio-app 请求 `text-pro`。它使用自己的调用凭据，不需要开一个 Agent 会话。 | journey | caller |
| from-edge | 织光网关 | 登记入口号，核验身份与限额。Go 按业务原单授权并确认预算。被拒绝的请求即使没有出站也能追踪。 | journey | entry |
| from-route | 上游调度 | 检查授权、健康和并发，只选一个合格目标。Go 批准实际成员，网关记录实际线路与凭据标识。 | journey | route |
| from-direct | 厂商直连 A | 单路只访问 A。模型映射为 `text-pro-v3`。记录响应声明、有效输出和费用回执，一笔原单至多核销一次。 | journey | direct |
| from-host | 自建推理 H | 若 H 已核准且被选为备用，A 不可用时 H 可承接新单。A 已受理的请求继续查原任务。 | journey | hosted |
| from-relay | 外部中转 B | 另一条可选线路。单独核对额度、价格和披露范围。只展示能够证明的下一跳。 | journey | relay |

## 需要改分配时，直接改当前设置 {#settings}

| 管理入口 | 操作 | 生效范围 |
| --- | --- | --- |
| 供应商 | 点名称配置模型，点密钥管理账号 | 开关控制接入，停用项收起。显示尾号只露出末四位 |
| 请求 | 点路径上的时间查看每次尝试 | 分别核对请求模型、发送型号和上游声明型号 |
| 服务 → 路由策略 | 选已核验账号，调优先级和权重，保存路由 | 每个服务保留一套设置。新请求读取当前成员 |
| 路由策略 → 试算分配 | 按需查看可用容量和未选原因 | 不联系供应商，不消耗额度。跳过试算也能保存 |
| 调用方 → 应用限额 | 填每分钟请求数，选择交互或批量，保存流量设置 | 同一应用的凭据共用限额。调整后沿用当前窗口 |
| 请求 → 实际尝试 | 查看来源、选路、出站模型和用量 | 读原请求的真实记录，调整路由不会改写过去 |

@callout level=note title="本地浏览器验证"
同一应用从每分钟 60 次调到 71 次，刷新后仍为 71 次。此前两次选路的请求仍可复盘。测试使用本地上游和隔离数据库。

## 服务为何接不了新单？ {#incident}

@workflow id=trouble title="从入口号追到故障范围 · 每一步都保留当时的证据"
| role backend | 服务状态 |
| role security | 流量保护 |
| role cloud | 真实出站 |
| live | 实例就绪 | backend |
| scope | 调用方准入 | security |
| stock | 线路与余量 | security |
| sent | 上游受理 | cloud |
| end | 交付和回执 | backend |
| live > scope | |
| scope > stock | |
| stock > sent | |
| sent > end | |

| 所见证据 | 诊断 | 处理 |
| --- | --- | --- |
| 进程在线，额度存储失联 | 保护依赖不可用 | 503，暂停新单，保留可用的原单查询 |
| 应用达到窗口上限 | 入口限流 | 429，零出站，显示等待时间 |
| A 故障，H 已获等价授权 | 服务降级 | 新请求可走 H，A 按独立证据恢复 |
| 收到部分内容后断流 | 交付不完整 | 保留原单，停止自动重发 |
| 只知道目录可访问 | 模型健康未知 | 等待有效样本，不做收费探测 |

## 12 次到达，为什么只有 10 次出站？ {#volume span=6}

@facts
| 1 次入口拒绝 | 受限应用没有触达任何模型。 |
| 1 次重放 | 查询已有原单，没有新增采购。 |
| 10 个新操作 | 各发出一次，9 次完成，1 次受理未知。 |

@callout level=note title="先看请求路径，再定位受限资源"
| 「请求」看尝试、限流与交付。「服务」调整执行限额、查本机熔断。「路由组」设置策略和成员。「供应商」探测目录。「用量」核对收费。 |

## 同级服务怎样按余量分流？ {#balance span=6}

```mermaid title="独立额度组 · 合成目标份额（%）"
xychart-beta
  x-axis ["资源组甲", "资源组乙"]
  y-axis "%" 0 --> 100
  bar "常态" [80, 20]
  bar "甲余量下降" [20, 80]
```

同级两组原可承接 80 和 20 次。甲只剩 5 次时，份额从 80% 变成 `5 ÷ 25 = 20%`。同组增加密钥不会增加共享额度。备用层不参与这次分流。

## 一个组如何选中模型？ {#routing-group}

管理台新建 `group/story`，选择来自不同供应商的对话模型，或开启自动成组并填写模型标识匹配词。在「服务」中给应用签发组凭据。

@workflow id=groupselect title="先选模型，再选线路"
| role frontend | 调用方 |
| role security | 准入 |
| role backend | 调度 |
| requestalias | SDK 对话组 | frontend |
| intersection | 成员与授权交集 | security |
| denied | 拒绝新请求 | security |
| pick | 选择模型 | backend |
| contract | 合同内选线路 | backend |
| outcome | 记录组和出站 | backend |
| requestalias > intersection | |
| intersection > denied | 无候选 |
| intersection > pick | 有候选 |
| pick > contract | |
| contract > outcome | |


自动匹配会随目录变化，既有凭据的授权范围保持不变。模拟两模型权重 4∶1，200 次选路中 A 命中 162 次、B 命中 38 次。报价确认沿用原模型，结果未知时不跨模型重发。

## 从服务追到一次故障切换 {#pool-view}

在「路由组」的模型线路下打开「成员」。默认单路保存策略后进入已配置列表。以下为两组独立模拟，线路名经过映射。

| 查看层级 | 资源优先场景 | 熔断切换场景 |
| --- | --- | --- |
| 服务 pool-chat | 900 条请求，按可用资源分配 | 6 条请求，5 条多次尝试，均跨线路 |
| 华东直连 | A 空闲 8 位，预计占 66.7% | A 连接失败 5 次，下一次试算被排除 |
| 华南中转 | B、C 分别空闲 3 位和 1 位 | B 承接 6 次，C 保持备用 |
| 线路成员 | 查看分钟余量、共享额度组和权重 | 展开多次尝试记录，核对 A 失败、B 完成及原单结果 |

**怎样核对数量？** 前五条各尝试两次，第六条直接走 B。共 11 次出站，仍是 6 条请求。顶部统计整个小时，成员出站只统计最近 100 条请求中的尝试。

## 哪些保护已经复验？ {#components}

| 组件 | 隔离试验结果 | 适用边界 |
| --- | --- | --- |
| Go rate [](source:rate) | 突发 10 次后，第 6 秒可再放行 1 次 | 单实例令牌桶 |
| Nest Throttler [](source:nest) | 每实例限 10 次，两个进程共放行 20 次 | 默认按进程和接口统计 |
| Fastify 限流与 Redis [](source:fastify) | 两进程合发 240 次，10 次放行，230 次返回 429 | 认证后共用同一键，断开存储返回 503 |
| Fastify 路由熔断 [](source:circuit) | 同路径的健康目标也被拦截，试探峰值 3 次 | 暂不用于多模型共享路径 |
| Opossum 出站熔断 [](source:opossum) | 恢复时两个进程各放行 1 次，共 2 次 | 独立维护库，未满足全局单次试探 |
| Nest Terminus [](source:terminus) | 备用故障返回 200 降级，必需依赖断开后就绪返回 503 | 存活仍返回 200，另一实例就绪不受影响 |

表中数据来自隔离实验。网关用 Fastify 和 Redis 限流，用 Opossum 按目标保护出站。Terminus 聚合就绪状态。Go 用信号量预留交互并发。

## 如何分批切换？ {#migration span=6}

@facts
| 接入前 | 登记服务与调用方，盘点所有模型出口和共享限制。 |
| 首轮 | 只接厂商 A，验证同步、流、取消、停机与回执。 |
| 扩展 | 验证同合同备用，再逐步开启号池、外部中转或容量分流。 |
| 故障 | 停用故障线路，保留原任务查询和补报。没有合格目标时明确拒绝。 |

## 评审时逐项核对 {#checks span=6}

- [ ] 不配置外部中转，完成一次工作室调用。
- [ ] 用入口号查到零出站的拒绝原因。
- [ ] 断开共享额度存储，确认新单停止。
- [ ] 隔离 A，只有已授权的新单可以选择 H。
- [ ] 部分流中断后，第二条线路没有收到重发。
