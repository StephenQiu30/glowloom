import {createHash} from 'node:crypto';
import type {AgentOptions, AgentTool} from '@earendil-works/pi-agent-core';
import {z} from 'zod';
import type {SkillSummary} from '../skill/skill-definition.loader.js';
import type {ToolDelivery} from '../tool-calling/tool-delivery.helper.js';
import {isReference} from '../tool-calling/reference-content.helper.js';
import type {PiAgentRole} from './pi-runtime.types.js';
import type {RunLoopBudget} from './run-loop-budget.service.js';
import {stableReadKey, truncateToolText} from './pi-tool-bridge.helper.js';

export interface PiSharedCounters {
  writeUnknown: boolean;
  totalTurns: number;
  totalToolCalls: number;
}

export interface PiGuardHooksInput {
  role: PiAgentRole;
  signal: AbortSignal;
  skillList: readonly SkillSummary[];
  delivery: ToolDelivery<SkillSummary>;
  readNames: ReadonlySet<string>;
  maxTotalTurns: number;
  localMaxSteps: number;
  maxToolSteps: number;
  runBudget?: RunLoopBudget;
  counters: PiSharedCounters;
  applySkill: (skill: SkillSummary) => AgentTool[] | undefined;
  onSkillActivated?: (name: string) => Promise<void>;
}

export interface PiGuardHooksResult {
  hooks: Pick<
    AgentOptions,
    | 'prepareRequest'
    | 'beforeToolCall'
    | 'afterToolCall'
    | 'finishTurn'
    | 'prepareNextTurnWithContext'
  >;
  getReceiptReply: () => string | undefined;
  isRejectedRepeat: () => boolean;
  getFatalError: () => unknown;
}

/**
 * Composable Pi `Agent` lifecycle hooks enforcing turn/tool budgets,
 * write-unknown isolation, repeated-read circuit breaking, skill tool scoping,
 * oversized tool-result truncation, and confirmed single-write early finish.
 */
export function createPiGuardHooks(
  input: PiGuardHooksInput,
): PiGuardHooksResult {
  const {
    role,
    signal,
    skillList,
    delivery,
    readNames,
    maxTotalTurns,
    localMaxSteps,
    maxToolSteps,
    runBudget,
    counters,
    applySkill,
    onSkillActivated,
  } = input;

  let receiptReply: string | undefined;
  let activeTools: AgentTool[] | undefined;
  let localTurns = 0;
  let lastRead = '';
  let repeatedReads = 0;
  let rejectedRepeat = false;
  let fatalError: unknown;
  const rejectedReads = new Set<string>();

  const isLookup = (name: string) => readNames.has(name);

  const fail = (error: Error): never => {
    fatalError = error;
    throw error;
  };

  const hooks: PiGuardHooksResult['hooks'] = {
    finishTurn({message}) {
      // A truncated tool batch may contain complete-looking, unsafe arguments.
      if (message.stopReason === 'length') return {action: 'end'};
    },

    prepareNextTurnWithContext({context}) {
      if (!activeTools) return;
      return {context: {...context, tools: activeTools}};
    },

    prepareRequest() {
      signal.throwIfAborted();
      if (counters.writeUnknown)
        fail(new Error('plan_step_write_receipt_unconfirmed'));
      if (rejectedRepeat || repeatedReads >= 3)
        fail(new Error('agent_no_progress'));
      if (counters.totalTurns + 1 > maxTotalTurns) {
        fail(new Error('Pi agent exhausted its turn limit'));
      }
      if (localTurns + 1 > localMaxSteps) {
        fail(
          new Error(
            role === 'producer'
              ? 'Pi agent exhausted its turn limit'
              : `Pi expert ${role} exhausted its step budget`,
          ),
        );
      }
      if (runBudget && !runBudget.takeTurn()) {
        fail(new Error('Pi run exhausted its shared turn limit'));
      }
      receiptReply = undefined;
      counters.totalTurns += 1;
      localTurns += 1;
    },

    async beforeToolCall(ctx) {
      signal.throwIfAborted();
      const calls = ctx.assistantMessage.content.filter(
        block => block.type === 'toolCall',
      );
      if (
        ctx.assistantMessage.stopReason !== 'toolUse' ||
        new Set(calls.map(call => call.id)).size !== calls.length
      ) {
        fatalError = new Error(
          'Model tool arguments are incomplete or ambiguous',
        );
        return {
          block: true,
          terminate: true,
          reason: '工具请求不完整，已取消本批操作。',
        };
      }
      if (counters.writeUnknown) {
        return {
          block: true,
          reason: '写入结果待核实',
          terminate: true,
        };
      }
      if (
        activeTools &&
        !activeTools.some(tool => tool.name === ctx.toolCall.name)
      ) {
        return {block: true, reason: '当前 Skill 不允许调用该工具'};
      }
      if (
        isLookup(ctx.toolCall.name) &&
        rejectedReads.has(stableReadKey(ctx.toolCall.name, ctx.args))
      ) {
        rejectedRepeat = true;
        return {
          block: true,
          reason: '相同读取已失败，请修改参数或重新选择来源。',
          terminate: true,
        };
      }
      if (counters.totalToolCalls + 1 > maxToolSteps) {
        return {
          block: true,
          reason:
            '已达到本轮工具调用次数上限，请基于现有授权证据直接给出结论并说明缺口。',
          terminate: true,
        };
      }
      // Secondary guard: experts may never invoke nested delegations.
      if (role !== 'producer' && ctx.toolCall.name === 'delegate') {
        return {
          block: true,
          reason: '领域专家不允许再次委派其他专家。',
        };
      }
      if (runBudget && !runBudget.takeToolCall()) {
        return {
          block: true,
          reason: '已达到当前任务共享工具调用上限。',
          terminate: true,
        };
      }
      counters.totalToolCalls += 1;
      const activation = delivery.implicitSkill(
        ctx.toolCall.name,
        !!activeTools,
      );
      if (activation?.reason) return {block: true, reason: activation.reason};
      if (activation?.skill) {
        await onSkillActivated?.(activation.skill.name);
        activeTools = applySkill(activation.skill) ?? activeTools;
      }
      return undefined;
    },

    async afterToolCall(ctx) {
      const rawText = ctx.result.content
        .map(part => (part.type === 'text' ? part.text : ''))
        .join('\n');
      const name = ctx.toolCall.name;
      if (name === 'skill_activate' && !ctx.isError) {
        const selected = z.object({name: z.string().trim()}).parse(ctx.args);
        const skill = skillList.find(item => item.name === selected.name);
        if (skill) activeTools = applySkill(skill) ?? activeTools;
      }
      // A model may repair parameters, but must not submit the same rejected
      // lookup again. Distinct calls may finish out of order.
      if (ctx.isError && isLookup(name)) {
        rejectedReads.add(stableReadKey(name, ctx.args));
      }
      if (
        isLookup(name) &&
        ctx.assistantMessage.content.filter(part => part.type === 'toolCall')
          .length === 1
      ) {
        const key = createHash('sha256')
          .update(JSON.stringify([name, ctx.args, ctx.isError, rawText]))
          .digest('hex');
        repeatedReads = key === lastRead ? repeatedReads + 1 : 1;
        lastRead = key;
      } else {
        lastRead = '';
        repeatedReads = 0;
      }
      if (isReference(name)) return;
      const reply = delivery.receipt(
        ctx.toolCall.id,
        !ctx.isError &&
          ctx.assistantMessage.stopReason === 'toolUse' &&
          ctx.assistantMessage.content.filter(part => part.type === 'toolCall')
            .length === 1,
      );
      if (reply) {
        signal.throwIfAborted();
        receiptReply = reply;
        // End the batch, not the run. Pi still drains steering and follow-ups.
        return {terminate: true};
      }
      const bounded = truncateToolText(rawText, name);
      if (bounded !== rawText) {
        return {
          content: [{type: 'text' as const, text: bounded}],
        };
      }
      return undefined;
    },
  };

  return {
    hooks,
    getReceiptReply: () => receiptReply,
    isRejectedRepeat: () => rejectedRepeat,
    getFatalError: () => fatalError,
  };
}
