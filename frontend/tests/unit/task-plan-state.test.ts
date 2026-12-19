import { describe, expect, it } from "@jest/globals";
import {
  applyPlanStepUpdate,
  mergeRun,
  readCompletedOperationIds,
  orderedBatchOperationIds,
  readIntentClassified,
  readTaskPlan,
  type ConversationRun,
} from "@/components/conversations/conversation-state";

describe("conversation task plan & intent state", () => {
  it("parses intent.classified payloads safely", () => {
    expect(
      readIntentClassified({
        primary_domain: "composite_workflow",
        secondary_domains: ["knowledge_research", "canvas_design"],
        complexity: "planned_dag",
        confidence: 0.9,
        source: "rule",
        recommended_skills: ["continuity-audit"],
      }),
    ).toEqual({
      primary_domain: "composite_workflow",
      secondary_domains: ["knowledge_research", "canvas_design"],
      complexity: "planned_dag",
      confidence: 0.9,
      source: "rule",
      recommended_skills: ["continuity-audit"],
    });

    expect(readIntentClassified({ primary_domain: "" })).toBeUndefined();
    expect(
      readIntentClassified({
        primary_domain: "qa_chat",
        complexity: "unknown",
      }),
    ).toBeUndefined();
  });

  it("parses plan.created and applies plan.step.updated transitions", () => {
    const plan = readTaskPlan({
      plan_id: "plan:abc123",
      version: 1,
      replan_count: 0,
      steps: [
        {
          step_id: "S1",
          title: "核查项目知识与已授权证据",
          kind: "retrieve",
          role: "continuity_reviewer",
          depends_on: [],
          status: "pending",
        },
        {
          step_id: "S2",
          title: "在画布构建与同步可视化节点",
          kind: "tool",
          role: "producer",
          depends_on: ["S1"],
          status: "pending",
        },
      ],
    });
    expect(plan?.steps).toHaveLength(2);

    const updated = applyPlanStepUpdate(plan, {
      plan_id: "plan:abc123",
      version: 1,
      step_id: "S1",
      title: "核查项目知识与已授权证据",
      status: "completed",
      output_summary: "已核查第1-2集伏笔 [E1]",
      duration_ms: 620,
    });
    expect(updated?.steps[0]).toMatchObject({
      step_id: "S1",
      status: "completed",
      output_summary: "已核查第1-2集伏笔 [E1]",
      duration_ms: 620,
    });
    expect(updated?.steps[1]?.status).toBe("pending");

    // Ignores updates targeting a different plan_id.
    const unchanged = applyPlanStepUpdate(updated, {
      plan_id: "plan:other",
      step_id: "S2",
      status: "running",
    });
    expect(unchanged).toBe(updated);
  });

  it("preserves live intent and taskPlan across mergeRun snapshot refreshes", () => {
    const baseSnapshot: API.RunSnapshot = {
      root_run_id: "run-1",
      session_id: "sess-1",
      submission_id: "sub-1",
      goal: "核查并画布排版",
      snapshot_cursor: "1:1",
      execution_available: true,
      events: [],
      manifest: {},
      state: {
        status: "running",
        execution_revision: 1,
      },
      messages_page: {
        items: [],
        through: "1:1",
      },
    };
    const current: ConversationRun = {
      snapshot: baseSnapshot,
      messages: [],
      intent: {
        primary_domain: "composite_workflow",
        secondary_domains: ["knowledge_research", "canvas_design"],
        complexity: "planned_dag",
        confidence: 0.9,
        source: "rule",
        recommended_skills: [],
      },
      taskPlan: {
        plan_id: "plan:abc",
        version: 1,
        replan_count: 0,
        steps: [
          {
            step_id: "S1",
            title: "核查证据",
            kind: "retrieve",
            role: "continuity_reviewer",
            depends_on: [],
            status: "running",
          },
        ],
      },
    };

    const merged = mergeRun(current, {
      ...baseSnapshot,
      snapshot_cursor: "1:2",
      state: { status: "running", execution_revision: 2 },
    });

    expect(merged.intent).toEqual(current.intent);
    expect(merged.taskPlan).toEqual(current.taskPlan);
    const restored = mergeRun(undefined, {
      ...baseSnapshot,
      events: [
        {
          event_type: "plan.created",
          payload: { ...current.taskPlan, version: 2 },
        },
        {
          event_type: "plan.step.updated",
          payload: {
            plan_id: "plan:abc",
            version: 2,
            step_id: "S1",
            status: "completed",
          },
        },
        {
          event_type: "plan.step.updated",
          payload: {
            plan_id: "plan:abc",
            version: 1,
            step_id: "S1",
            status: "running",
          },
        },
      ],
    });
    expect(restored.taskPlan?.steps[0]?.status).toBe("completed");
    const terminal = mergeRun(undefined, {
      ...baseSnapshot,
      events: [
        { event_type: "run.failed", payload: { task_plan: current.taskPlan } },
      ],
    });
    expect(terminal.taskPlan).toEqual(current.taskPlan);
  });

  it("restores only the exact approved batch order across receipt replays", () => {
    const ids = [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ];
    const items = ids.map((operation_id) => ({
      operation_id,
      model_key: "m",
      mode: "text2image",
      final_prompt: "雨夜",
      price_version: "1",
      canvas_revision: 0,
      quote_micros: 1,
    }));
    const approval = {
      proposal_id: "p",
      candidate_hash: "hash",
      quote_micros: 2,
      budget_micros: 2,
      candidate: {
        batch_id: "group",
        kind: "operation_batch",
        total_micros: 2,
        canvas_revision: 0,
        items,
      },
    };
    const result = {
      batch_id: "group",
      confirmed_count: 2,
      quote_total_micros: 2,
      items: ids
        .map((operation_id) => ({ operation_id, reservation_id: operation_id }))
        .reverse(),
    };
    expect(orderedBatchOperationIds(result, approval)).toEqual(ids);
    for (const invalid of [
      { ...result, batch_id: "another" },
      { ...result, confirmed_count: 1 },
      { ...result, quote_total_micros: 1 },
      { ...result, items: result.items.slice(1) },
      { ...result, items: [result.items[0], result.items[0]] },
      {
        ...result,
        items: [
          result.items[0],
          { ...result.items[1], reservation_id: ids[1] },
        ],
      },
    ])
      expect(orderedBatchOperationIds(invalid, approval)).toBeUndefined();
    expect(orderedBatchOperationIds(result, undefined)).toBeUndefined();
  });

  it("extracts confirmed single and batch operation IDs from run.completed payload", () => {
    const op1 = "11111111-1111-4111-8111-111111111111";
    const op2 = "22222222-2222-4222-8222-222222222222";
    const op3 = "33333333-3333-4333-8333-333333333333";

    expect(
      readCompletedOperationIds({
        decision_id: "dec-1",
        operation_id: op1,
        reservation_id: op1,
      }),
    ).toEqual([op1]);

    expect(
      readCompletedOperationIds({
        decision_id: "dec-2",
        batch_id: "batch-1",
        confirmed_count: 2,
        items: [
          { operation_id: op2, reservation_id: op2 },
          { operation_id: op3, reservation_id: op3 },
          { operation_id: op2, reservation_id: op2 },
          { operation_id: "invalid-id" },
        ],
      }),
    ).toEqual([op2, op3]);

    expect(readCompletedOperationIds(undefined)).toEqual([]);
  });
});
