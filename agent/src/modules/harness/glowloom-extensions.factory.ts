import {createHash} from 'node:crypto';
import type {Context} from '@earendil-works/chord/context';
import type {JsonValue} from '@earendil-works/chord/json';
import type {AssistantMessage} from '@earendil-works/pi-ai';
import {
  AssistantEntry,
  configure,
  defineExtension,
  defineSignal,
  defineTool,
  hook,
  section,
  ToolTask,
  type EntryId,
  type Extension,
  type TaskId,
  type ToolExecutionApi,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import {bool, obj, opt, str} from '@earendil-works/pi-schema';
import {AGENT_RUNTIME_DEFAULTS} from '../../config/agent-defaults.config.js';
import {resolveJsonSchema} from '../../common/json-schema.helper.js';
import {truncateToolText} from '../pi/pi-tool-bridge.helper.js';
import {canReplayRead} from '../tool-calling/tool-policy.service.js';
import {extractAssistantText} from './harness-event-projector.helper.js';

const DEFAULT_EXPIRED_MESSAGE =
  'Approval timed out; operation was not executed.';
const DEFAULT_REJECTED_MESSAGE =
  'Approval was declined; operation was not executed.';

/**
 * Durable signal carrying a creator's approval decision from Go Backend / UI
 * to a parked `ToolTask` inside the official Pi `Harness`.
 */
export const ApprovalDecisionSignal = defineSignal({
  name: 'glowloom.approval.decision',
  version: 1,
  schema: obj({
    approved: bool(),
    decisionId: str(),
    reason: opt(str()),
  }),
});

export interface PendingApprovalNotice {
  taskId: TaskId;
  key: string;
  toolName: string;
  args: Record<string, unknown>;
  until: number;
}

export interface ApprovalGateExtensionOptions {
  name?: string;
  requiresApproval: (
    toolName: string,
    args: Record<string, unknown>,
  ) => boolean;
  onApprovalRequested?: (notice: PendingApprovalNotice) => void;
  ttlMs?: number;
  expiredMessage?: string;
  rejectedMessage?: string;
}

function stableArgsDigest(
  toolName: string,
  args: Record<string, unknown>,
): string {
  const canonical = JSON.stringify([toolName, args], (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map(k => [k, (value as Record<string, unknown>)[k]]),
        )
      : value,
  );
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Official Pi Durable `beforeTool` approval gate.
 * Parks risky/billable tool calls on `ApprovalDecisionSignal` with zero memory
 * held while waiting; survives full process restarts and resumes once Go/UI
 * delivers the signal via `harness.signal(...)`.
 */
export function createApprovalGateExtension(
  options: ApprovalGateExtensionOptions,
): Extension {
  const ttlMs = options.ttlMs ?? AGENT_RUNTIME_DEFAULTS.approvalTtlMs;
  const expiredMessage = options.expiredMessage ?? DEFAULT_EXPIRED_MESSAGE;
  const rejectedMessage = options.rejectedMessage ?? DEFAULT_REJECTED_MESSAGE;
  return defineExtension({
    name: options.name ?? 'glowloom-approval-gate',
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, ctx) => {
          const args = (call.arguments ?? {}) as Record<string, unknown>;
          if (!options.requiresApproval(call.name, args)) {
            return undefined;
          }
          const key = stableArgsDigest(call.name, args);
          const state = await api.readSignal(ApprovalDecisionSignal, key, ctx);
          const until = await api.memo(
            `glowloom.approval.until.${key}`,
            api.now() + ttlMs,
            ctx,
          );
          if (state === undefined) {
            options.onApprovalRequested?.({
              taskId: api.taskId,
              key,
              toolName: call.name,
              args,
              until,
            });
            return {
              sleep: {
                signals: [ApprovalDecisionSignal.key(key)],
                until,
              },
            };
          }
          if (state.kind === 'expired') {
            return {block: expiredMessage};
          }
          if (!state.value.approved) {
            return {
              block: state.value.reason ?? rejectedMessage,
            };
          }
          return undefined;
        },
      }),
    ],
  });
}

export interface GlowloomToolsExtensionOptions {
  name: string;
  namespace?: {name: string; description: string; instructions?: string};
  systemSection?: {
    name: string;
    render: () => string | undefined;
    tag?: boolean;
  };
  toolset: Record<string, unknown>;
}

/**
 * Bridges Glowloom MCP/business toolsets into an official Pi Durable
 * `Extension`, mapping read-replay safety (`canReplayRead`), bounded output,
 * structured output, and incremental prompt sections.
 */
export function createGlowloomToolsExtension(
  options: GlowloomToolsExtensionOptions,
): Extension {
  const tools: ToolRegistration[] = [];

  for (const [name, resource] of Object.entries(options.toolset)) {
    if (
      !resource ||
      typeof resource !== 'object' ||
      !('execute' in resource) ||
      typeof resource.execute !== 'function'
    ) {
      continue;
    }
    const exec = resource.execute as (
      args: unknown,
      ctx: {toolCallId: string},
    ) => Promise<unknown>;
    const rawSchema =
      'inputSchema' in resource && resource.inputSchema
        ? resolveJsonSchema(resource.inputSchema)
        : {type: 'object', properties: {}};
    const description =
      'description' in resource && typeof resource.description === 'string'
        ? resource.description
        : name;
    const replaySafe = canReplayRead(name, resource);

    tools.push(
      defineTool({
        name,
        description,
        parameters: rawSchema,
        ...(replaySafe ? {replay: 'safe' as const} : {}),
        execute: async (args, api) => {
          const result = await exec(args, {toolCallId: String(api.taskId)});
          const rawText =
            typeof result === 'string'
              ? result
              : (JSON.stringify(result) ?? '');
          const text = truncateToolText(rawText, name);
          const isError =
            !!result &&
            typeof result === 'object' &&
            'isError' in result &&
            result.isError === true;
          const structuredOutput =
            result &&
            typeof result === 'object' &&
            'structuredContent' in result &&
            result.structuredContent !== undefined
              ? (result.structuredContent as JsonValue)
              : undefined;
          return {
            output: [{type: 'text', text}],
            ...(structuredOutput !== undefined ? {structuredOutput} : {}),
            ...(structuredOutput !== undefined
              ? {details: structuredOutput}
              : {}),
            isError,
          };
        },
      }) as ToolRegistration,
    );
  }

  return defineExtension({
    name: options.name,
    ...(options.namespace ? {namespace: options.namespace} : {}),
    tools,
    ...(options.systemSection
      ? {
          sections: [
            section(
              options.systemSection.name,
              () => options.systemSection!.render(),
              {tag: options.systemSection.tag ?? true},
            ),
          ],
        }
      : {}),
  });
}

async function readAssistantAnswerText(
  api: ToolExecutionApi,
  answer: EntryId,
  ctx: Context,
): Promise<string> {
  const entry = await api.commit(tx => tx.entry(AssistantEntry, answer), ctx);
  return extractAssistantText(
    entry?.model?.[0] as AssistantMessage | undefined,
  );
}

/**
 * Official Pi Durable foreground Subagent extension.
 * Creates a task-owned child `Conversation` inheriting parent extensions
 * (excluding itself to prevent recursion), submits idempotently with
 * `requestId: "subagent:" + api.taskId`, publishes `details.conversationId` for
 * live UI attachment, and cascades abort automatically.
 */
export interface SubagentExtensionOptions {
  name?: string;
  toolName?: string;
  description?: string;
  taskDescription?: string;
  instructionsDescription?: string;
}

export function createSubagentExtension(
  nameOrOptions: string | SubagentExtensionOptions = {},
  legacyDescription?: string,
): Extension {
  const opts: SubagentExtensionOptions =
    typeof nameOrOptions === 'string'
      ? {
          name: nameOrOptions,
          ...(legacyDescription ? {description: legacyDescription} : {}),
        }
      : nameOrOptions;
  const name = opts.name ?? 'glowloom-subagent';
  const toolName = opts.toolName ?? 'delegate_subagent';
  const description =
    opts.description ??
    'Delegate an independent subtask to a scoped child agent and return its final answer.';
  const taskDescription =
    opts.taskDescription ?? 'Clear objective for the delegated subtask';
  const instructionsDescription =
    opts.instructionsDescription ??
    'Optional role or delivery constraints for the child agent';

  const subagentExt: Extension = defineExtension({
    name,
    tools: [
      defineTool({
        name: toolName,
        description,
        parameters: obj({
          task: str({description: taskDescription}),
          instructions: opt(str({description: instructionsDescription})),
        }),
        replay: 'safe',
        execute: async (args, api, callContext) => {
          const parent = await api.agent(callContext);
          const childExtensions = parent.extensions.filter(
            ext => ext.name !== subagentExt.name,
          );
          const childId = await api.commit(async tx => {
            const existing = (
              await tx.scanConversations({ownerTaskId: api.taskId}, 1)
            ).items[0];
            if (existing !== undefined) return existing.id;
            const created = await tx.createConversation({
              ownership: {kind: 'task', taskId: api.taskId},
            });
            await configure(tx, created.id, {
              extensions: childExtensions,
              ...(args.instructions ? {instructions: args.instructions} : {}),
            });
            return created.id;
          }, callContext);

          await api.details({conversationId: childId}, callContext);
          const handle = (await api.conversation(childId, callContext))!;
          const submission = await handle.submit(
            {
              type: 'input',
              content: args.task,
              requestId: `subagent:${api.taskId}`,
            },
            callContext,
          );
          const settled = await submission.wait(callContext);
          if (settled.status !== 'done' || settled.type !== 'input') {
            return {
              output: [
                {
                  type: 'text',
                  text: `子任务未能完成（status=${settled.status}）`,
                },
              ],
              details: {conversationId: childId, status: settled.status},
              isError: true,
            };
          }
          const text = await readAssistantAnswerText(
            api,
            settled.answer,
            callContext,
          );
          return {
            output: [{type: 'text', text}],
            details: {conversationId: childId, status: 'done'},
          };
        },
      }),
    ],
  });
  return subagentExt;
}
