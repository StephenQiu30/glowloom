# Agent执行模块与工具委派实施计划

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD44](../prd/44-Agent执行模块与工具委派.md#module-ac)，主设计为[设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-delegation-design)。

## 1. 交付目标与来源 PRD

交付可独立验收的 Agent 执行模块，落实 AC-EXEC-01～05。让 Agent 工具调用、专家任务与长任务按授权行动，创作者能核对结果、审批、失败以及恢复状态。重试或重启后已完成写入和扣费只生效一次。

## 2. 前置条件与依赖

实施前按[项目 Agent 协作与协议规范](../../PROJECT.md#agent-protocol-standards)记录规范版本、SDK、传输绑定与项目扩展。验证时在 QA-EXEC-01 和 QA-EXEC-05 分别记录双端握手与能力协商、协议错误和业务错误、与规范匹配的授权和结果。

消费 Plan50 的模式、行动、计划输出，同时以稳定能力合同与领域 owner 开发隔离测试。长 DAG 依赖已具备原操作查询和幂等写的 owner、隔离 Temporal 和 Go 回执接口。

现有迁移入口见 [工具监督](../../../agent/src/modules/tool-calling/tool-orchestrator.service.ts)、[Go 组合入口](../../../backend/internal/app/agent/wiring.go)、[DAG Workflow 定义](../../../agent/src/modules/orchestration/temporal/workflows/stage-dag.workflow.ts)、[DAG 回归](../../../agent/tests/orchestration-engine.test.ts)。

<a id="module-tasks"></a>

## 3. 分阶段任务、顺序与交付物

先核对当前源码和验收证据，再按任务顺序迁移。现有功能符合验收时复用实现并取得当前版本的结果。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-EXEC-01 · 统一受权执行 | 将 Pi 钩子、ToolPolicy、ToolOrchestrator 和 MCP 调用接入同一执行入口。Go 组合根逐域绑定 owner 查询和命令端口，执行时复核实时 ACL。 | 有效果分类、版本、超时、重试和 operation identity 的调用接口，支持旧 MCP 名称兼容。 | AC-EXEC-01 |
| T-EXEC-02 · 工具调用 Agent 与领域专家 | 复用 Pi delegate 角色装配，增加工具调用角色和委派请求、结果合同。限定单层委派、父预算、有效工具集合和取消传播。统一回传依据、缺口与回执。 | 工具调用与专家委派共用监督路径，按 Run 与步骤有可核对的结果记录。 | AC-EXEC-02 |
| T-EXEC-03 · 持久执行、回执和恢复 | 让实际 planned_dag 主路径启动 stageDagWorkflow，将 I/O 移至 Activity。按现有 HITL 合同等待，按 operation identity 对账，投影持久状态与回执到现有 Run 读模型。 | Runtime 到 Temporal 的真实接线，持久步骤与回读路径，通过版本保留旧 Run 的恢复能力。 | AC-EXEC-03 |
| T-EXEC-04 · 真实子角色与步骤执行 | 用角色 ID 和能力版本驱动子 Agent 调度，替换按节点生成 stage-only Producer、按提示词模拟 DAG 专家两条路径。显式允许集合交集为空时返回能力缺失。由已核实的 effect、资源依赖与实际回执决定并发和完成。 | 步骤具有结构化派发和返回合同。专业步骤只作为子任务，确定命令使用执行模块，写入/等待/待核实按回执区分。 | AC-EXEC-04 |
| T-EXEC-05 · A2A 跨服务委派 | 在统一委派接口增加 A2A HTTP+JSON v1.0 适配。配置 Agent Card、能力与授权。先实现两个独立进程的 SendMessage、GetTask、CancelTask。落定委派键与远端任务映射的持久化方案后，接入原 Run 回读和恢复。详见 [设计56 §4.13](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-to-agent)。 | 隔离的远端只读审稿服务可运行。一次中断、重复提交或 Worker 重启仍关联同一任务，有可复查的证据、状态与取消结果。 | AC-EXEC-05 |

### 切换与回退

按 capability 先切只读再切一个非计费写。失败关闭新 Run 准入并核对在途回执。审批中、待核实和已受理步骤保留原操作身份，核对一致后再恢复准入。

## 4. 验证步骤、通过条件与证据记录

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-EXEC-01 | AC-EXEC-01 | 在 Go owner 隔离环境验证旧合同、只读重试、版本拒绝、撤权、写结果未知和原回执查询。 | 未运行 |
| QA-EXEC-02 | AC-EXEC-02 | 用现有 Pi fixture 加夹具工具覆盖参数修复、权限变化、预算耗尽和取消，并核对业务调用数。 | 未运行 |
| QA-EXEC-03 | AC-EXEC-03 | 隔离 Temporal、PostgreSQL、Go 和 SSE，以三个故障点重复运行，核对 History、原回执、隔离账本和页面。 | 未运行 |
| QA-EXEC-04 | AC-EXEC-04 | 在隔离场景核对步骤与实际 Pi 角色、允许能力交集、受限并发、等待状态、取消及写入回执。 | 未运行 |
| QA-EXEC-05 | AC-EXEC-05 | 运行两个独立服务，记录协议版本、父 Run、委派 ID、远端 taskId 和 Artifact 引用。覆盖重复提交、回包丢失后重启、撤权、取消及能力版本不匹配，核对原 Run 与远端任务记录。 | 未运行 |

## 5. 交付检查与遗留事项

验收记录需包含版本、环境、样例、Run、实际结果和限制。模块内通过后由 [Plan48](48-Agent执行链路解耦与任务恢复实施计划.md) 执行跨模块联验。状态见 [BACKLOG](../../../BACKLOG.md)。
