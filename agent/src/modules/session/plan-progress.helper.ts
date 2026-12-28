import {asRecord} from '@/modules/session/session-identity.helper.js';
import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '@/modules/orchestration/orchestration.types.js';

export function planStepProgress(step: TaskPlanStep) {
  return {
    step_id: step.stepId,
    title: step.title,
    kind: step.kind,
    role: step.role,
    depends_on: step.dependsOn,
    status: step.status,
    ...(step.outputSummary ? {output_summary: step.outputSummary} : {}),
    ...(step.errorCode ? {error_code: step.errorCode} : {}),
    ...(step.durationMs !== undefined ? {duration_ms: step.durationMs} : {}),
  };
}

export function planProgress(plan: TaskPlanSnapshot) {
  return {
    plan_id: plan.planId,
    version: plan.version,
    replan_count: plan.replanCount,
    steps: plan.steps.map(planStepProgress),
  };
}

type ProgressRow = {
  planId: string;
  version: number;
  stepId: string;
  state: string;
  definition: unknown;
  operations: unknown;
};

// A receipt proves one operation, never the rest of a step or a media delivery.
export function partialDelivery(
  rows: ProgressRow[],
  livePlan: unknown,
  rejectedImageCall?: string,
) {
  const confirmed = new Set<string>();
  const pending = new Set<string>();
  let canvasWrite = false;
  for (const row of rows) {
    for (const [key, value] of Object.entries(asRecord(row.operations))) {
      if (key === 'review') continue;
      const op = asRecord(value);
      // A stored price quote is not an order, a draft write or a delivery.
      if (op.name === 'operation_quote' || op.name === 'operation_batch_quote')
        continue;
      const id = [op.owner ?? 'business', op.callId ?? key].join('/');
      if (op.receiptId) {
        confirmed.add(id);
        if (
          op.owner === 'canvas' &&
          (op.name === 'create_scene' || op.name === 'patch_nodes')
        )
          canvasWrite = true;
      } else pending.add(id);
    }
  }
  for (const id of confirmed) pending.delete(id);

  const latest = rows[0];
  const live = asRecord(livePlan);
  const current = Array.isArray(live.steps) ? live.steps.map(asRecord) : [];
  const durable = latest && latest.planId !== 'pi:run';
  const steps = durable
    ? rows
        .filter(
          row => row.version === latest.version && row.planId === latest.planId,
        )
        .map(row => {
          const step = asRecord(row.definition);
          const prior = current.find(
            item => item.step_id === row.stepId && item.status === row.state,
          );
          const summary = prior?.output_summary;
          return {
            step_id: row.stepId,
            title: step.title,
            kind: step.kind,
            role: step.role,
            depends_on: step.dependsOn,
            status:
              row.state === 'ready'
                ? 'pending'
                : row.state === 'running' || row.state === 'waiting_approval'
                  ? 'failed'
                  : row.state,
            ...(row.state === 'completed' && typeof summary === 'string'
              ? {output_summary: summary.slice(0, 240)}
              : {}),
            ...(typeof prior?.error_code === 'string'
              ? {error_code: prior.error_code}
              : {}),
            ...(typeof prior?.duration_ms === 'number'
              ? {duration_ms: prior.duration_ms}
              : {}),
          };
        })
    : current;
  const completed = steps.filter(step => step.status === 'completed');
  if (!confirmed.size && !pending.size && !completed.length) return;
  const lines: string[] = [];
  if (
    rejectedImageCall &&
    !pending.size &&
    confirmed.size === 1 &&
    confirmed.has('canvas/' + rejectedImageCall)
  )
    lines.push('已驳回生图方案。画布草稿已保留，未提交生成。');
  else if (
    !durable &&
    !rejectedImageCall &&
    canvasWrite &&
    confirmed.size === 1 &&
    !pending.size
  )
    lines.push('已写入画布。请先核对画布内容，避免重复提交。');
  else if (confirmed.size) lines.push(`已确认 ${confirmed.size} 项写入。`);
  if (pending.size) lines.push(`${pending.size} 项写入待核实，请勿重复提交。`);
  for (const [i, step] of steps.entries()) {
    const label =
      typeof step.title === 'string'
        ? step.title.slice(0, 60)
        : `第 ${i + 1} 步`;
    const state =
      step.status === 'completed'
        ? '已完成'
        : step.status === 'pending'
          ? '未执行'
          : step.status === 'skipped'
            ? '已跳过'
            : '未完成';
    const summary =
      step.status === 'completed' && typeof step.output_summary === 'string'
        ? step.output_summary.trim().slice(0, 240)
        : '';
    lines.push('「' + label + '」' + state + '。' + summary);
  }
  return {
    text: lines.join(' '),
    details: {
      partial_delivery: {
        confirmed_writes: confirmed.size,
        unconfirmed_writes: pending.size,
        completed_steps: completed.map(step => step.step_id),
      },
      ...(durable
        ? {
            task_plan: {
              plan_id: latest.planId,
              version: latest.version,
              replan_count: latest.version - 1,
              steps,
            },
          }
        : {}),
    },
  };
}
