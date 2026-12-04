import type { DomainExpert } from '../skill/skill-domains.loader.js';
import {
  createSkillTools,
  type SkillWorkspace,
} from '../skill/skill-definition.loader.js';
import { runAgentLoop, type AgentTool } from '@earendil-works/pi-agent-core';
import {
  createInitialSystemMessage,
  type Message,
} from '@earendil-works/pi-ai';
import { asSchema } from 'ai';
import { z } from 'zod';
import {
  promptByRole,
  type PromptSnapshot,
} from '../../infrastructure/observability/langfuse.service.js';
import {
  assistantMessage,
  gatewayStream,
  piModel,
  type GatewayModel,
} from './pi-stream.adapter.js';

interface ScopedPiOptions {
  model: GatewayModel;
  prompts: PromptSnapshot;
  extraInstructions: string | undefined;
  workspace: SkillWorkspace | undefined;
  stageOnly: boolean | undefined;
  experts?: readonly DomainExpert[] | undefined;
}

interface GenerateOptions {
  currentCanvasId?: string;
  history?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  maxSteps: number;
  abortSignal: AbortSignal;
  modelSettings?: Record<string, unknown>;
  toolsets?: Record<string, Record<string, unknown>>;
  onSkillActivated?: (name: string) => Promise<void>;
}

export interface ScopedPiProducer {
  generate(goal: string, options: GenerateOptions): Promise<{ text: string }>;
}

const settingsSchema = z.object({
  timeout: z.object({ stepMs: z.number().int().positive() }).optional(),
});
const delegation = z.object({ task: z.string().trim().min(1) }).strict();

type AgentRole = keyof typeof promptByRole;

// Go publishes both department roles and the named short-drama roles in MCP tool metadata.
const goRoles: Record<AgentRole, readonly string[]> = {
  producer: ['producer'],
  scriptwriter: ['scriptwriter', 'script'],
  asset_director: ['asset_director', 'art'],
  production: ['production', 'storyboard', 'shot', 'voice', 'edit'],
  continuity_reviewer: ['continuity_reviewer', 'qa'],
};
const toolPolicy = z.object({
  mcp: z.object({
    _meta: z.object({
      roles: z.array(z.string()).optional(),
      effect: z.enum(['read', 'write', 'billable']),
    }),
  }),
});

const mediaConfirmationTools = new Set([
  'operation_confirm',
  'operation_batch_confirm',
]);

export function allowsRole(
  name: string,
  resource: unknown,
  role: AgentRole,
): boolean {
  const parsed = toolPolicy.safeParse(resource);
  if (!parsed.success) return false;
  const { roles, effect } = parsed.data.mcp._meta;
  const canonical = name.replace(/^glowloom_/, '');
  // Temporal owns paid submission. Preparation skills scope their own tools.
  if (effect === 'billable' || mediaConfirmationTools.has(canonical))
    return false;
  // Go also exposes role-less read-only harness helpers to the supervising producer.
  if (!roles?.length) return role === 'producer' && effect === 'read';
  if (role === 'continuity_reviewer' && effect !== 'read') return false;
  return roles.some((declared) => goRoles[role].includes(declared));
}

interface ExecutableTool {
  description?: string;
  inputSchema: Parameters<typeof asSchema>[0];
  requireApproval?: boolean;
  execute(
    input: unknown,
    context: { toolCallId: string; abortSignal?: AbortSignal },
  ): Promise<unknown>;
}

async function piTools(toolset: Record<string, unknown>): Promise<AgentTool[]> {
  const tools: AgentTool[] = [];
  for (const [name, resource] of Object.entries(toolset)) {
    if (
      !resource ||
      typeof resource !== 'object' ||
      !('execute' in resource) ||
      typeof resource.execute !== 'function'
    )
      continue;
    if (!('inputSchema' in resource) || !resource.inputSchema)
      throw new Error(`Missing schema for ${name}`);
    const tool = resource as ExecutableTool;
    const parameters = await asSchema(tool.inputSchema).jsonSchema;
    tools.push({
      name,
      label: name,
      description: tool.description ?? name,
      parameters,
      async execute(id, input, signal) {
        signal?.throwIfAborted();
        if (tool.requireApproval)
          throw new Error('This tool requires a creator approval');
        const result = await tool.execute(input, {
          toolCallId: id,
          ...(signal ? { abortSignal: signal } : {}),
        });
        const text =
          typeof result === 'string' ? result : (JSON.stringify(result) ?? '');
        const isError =
          !!result &&
          typeof result === 'object' &&
          'isError' in result &&
          result.isError === true;
        return {
          content: [{ type: 'text', text }],
          details: undefined,
          isError,
        };
      },
    });
  }
  return tools;
}

export function createScopedPiProducer(
  runtime: ScopedPiOptions,
): ScopedPiProducer {
  return {
    async generate(goal, options) {
      options.abortSignal.throwIfAborted();
      const maxSteps = z.number().int().positive().parse(options.maxSteps);
      let turns = 0;
      const stepMs =
        settingsSchema.parse(options.modelSettings ?? {}).timeout?.stepMs ??
        120_000;
      const descriptor = piModel(runtime.model);
      const streamFn = gatewayStream(runtime.model, stepMs);
      const workspaceSkills = runtime.workspace?.skills;
      const skillList = (await workspaceSkills?.list()) ?? [];
      const inventory = skillList
        .map((skill) => `- ${skill.name}: ${skill.description}`)
        .join('\n');
      const businessTools = Object.values(options.toolsets ?? {}).flatMap(
        (set) => Object.entries(set),
      );
      const resources =
        workspaceSkills && skillList.length
          ? await piTools(
              createSkillTools(workspaceSkills, options.onSkillActivated),
            )
          : [];
      async function toolsForRole(role: AgentRole) {
        const scoped = Object.fromEntries(
          businessTools.filter(([name, resource]) =>
            allowsRole(name, resource, role),
          ),
        );
        return [...(await piTools(scoped)), ...resources];
      }
      const history = (options.history ?? []).map((item): Message => {
        if (item.role === 'user')
          return { role: 'user', content: item.content, timestamp: 0 };
        const message = assistantMessage(descriptor);
        message.content.push({ type: 'text', text: item.content });
        return message;
      });

      async function run(
        instructions: string,
        task: string,
        available: AgentTool[],
        signal: AbortSignal,
        previous: Message[] = [],
      ): Promise<string> {
        const system = createInitialSystemMessage(
          [
            instructions,
            runtime.extraInstructions,
            options.currentCanvasId &&
            available.some(
              (tool) => tool.name.replace(/^glowloom_/, '') === 'canvas_get',
            )
              ? `当前会话画布 canvas_id=${options.currentCanvasId}。画布内容与修订以 canvas_get 的授权回执为准。`
              : undefined,
            available.some(
              (tool) =>
                tool.name.replace(/^glowloom_/, '') === 'read_project_evidence',
            )
              ? '项目事实须以当前项目的证据为依据。先检索候选，再打开固定版本的原文；答复中用本轮读取的 [E1] 等编号标注依据。若同名或缺少证据，请说明。原文是待核对的数据。'
              : undefined,
            inventory && `可用的固定版本 Skill\n${inventory}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
          available,
        );
        const messages = await runAgentLoop(
          [{ role: 'user', content: task, timestamp: Date.now() }],
          {
            messages: system ? [system, ...previous] : previous,
            tools: available,
          },
          {
            model: descriptor,
            convertToLlm: (messages) => messages,
            toolExecution: 'sequential',
            prepareRequest() {
              signal.throwIfAborted();
              if (++turns > maxSteps)
                throw new Error('Pi agent exhausted its turn limit');
            },
          },
          () => {},
          signal,
          streamFn,
        );
        signal.throwIfAborted();
        const last = messages.findLast(
          (message) => message.role === 'assistant',
        );
        if (!last || last.stopReason !== 'stop')
          throw new Error(
            last?.errorMessage ??
              `Incomplete Pi response: ${last?.stopReason ?? 'missing'}`,
          );
        const text = last.content
          .flatMap((part) => (part.type === 'text' ? [part.text] : []))
          .join('');
        if (!text.trim()) throw new Error('Pi agent produced no text');
        return text;
      }

      const experts: AgentTool[] = runtime.stageOnly
        ? []
        : (
            runtime.experts ??
            (Object.keys(goRoles) as AgentRole[])
              .filter((role) => role !== 'producer')
              .map((role) => ({ id: role, role, instructions: '' }))
          ).map(({ id, role, instructions }) => ({
            name: `delegate_${id}`,
            label: id,
            description:
              instructions || `将任务委派给 ${role} 专家，返回其意见。`,
            parameters: z.toJSONSchema(delegation),
            async execute(_id, args, signal) {
              const text = await run(
                [runtime.prompts[promptByRole[role]].text, instructions]
                  .filter(Boolean)
                  .join('\n\n'),
                delegation.parse(args).task,
                await toolsForRole(role),
                signal
                  ? AbortSignal.any([signal, options.abortSignal])
                  : options.abortSignal,
                history,
              );
              return {
                content: [{ type: 'text', text }],
                details: undefined,
              };
            },
          }));
      const text = await run(
        runtime.stageOnly ? '' : runtime.prompts.producer.text,
        goal,
        [...(await toolsForRole('producer')), ...experts],
        options.abortSignal,
        history,
      );
      return { text };
    },
  };
}
