import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pinnedSkillSchema } from '../../skill/skill-definition.loader.js';

const key = z.string().min(1).max(100);
const nodeSchema = z
  .object({
    id: key,
    skill: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(64),
    title: z.string().trim().min(1).max(160),
    task: z.string().trim().min(1).max(16_000),
    after: z.array(key).max(64),
  })
  .strict();
export const canvasWorkflowSchema = z
  .object({
    id: key,
    nodes: z.array(nodeSchema).min(1).max(64),
    source: z
      .object({
        canvasId: z.uuid(),
        revision: z.string().regex(/^[0-9]+$/),
        graphHash: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((graph, ctx) => {
    try {
      orderCanvasNodes(graph);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
export type CanvasWorkflow = z.infer<typeof canvasWorkflowSchema>;
export type CanvasStage = z.infer<typeof nodeSchema>;

export function orderCanvasNodes(graph: CanvasWorkflow): CanvasStage[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  if (nodes.size !== graph.nodes.length)
    throw new Error('Duplicate workflow node');
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: CanvasStage[] = [];
  function visit(id: string): void {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error('Workflow contains a cycle');
    const node = nodes.get(id);
    if (!node) throw new Error(`Workflow dependency missing: ${id}`);
    if (new Set(node.after).size !== node.after.length)
      throw new Error('Duplicate workflow connection');
    visiting.add(id);
    node.after.forEach(visit);
    visiting.delete(id);
    visited.add(id);
    ordered.push(node);
  }
  graph.nodes.forEach((node) => visit(node.id));
  return ordered;
}

const resultSchema = z.object({
  nodeId: key,
  title: z.string(),
  skillDigest: pinnedSkillSchema.shape.digest,
  text: z.string().refine((text) => text.trim().length > 0),
});
export type CanvasStageResult = z.infer<typeof resultSchema>;
const workflowInput = z.object({ runId: z.uuid() });

export type CanvasStageRunner = (
  stage: CanvasStage,
  upstream: CanvasStageResult[],
  signal: AbortSignal,
) => Promise<CanvasStageResult>;

export function canvasStageStepId(nodeId: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(nodeId))
    .digest('hex');
  return `canvas-stage-${digest}`;
}

export interface CanvasStepSnapshot {
  status: 'success' | 'failed';
  output?: CanvasStageResult;
}

export type CanvasWorkflowRunOutcome =
  | {
      status: 'success';
      result: { results: CanvasStageResult[] };
      steps: Record<string, CanvasStepSnapshot>;
    }
  | {
      status: 'failed';
      error: Error;
      steps: Record<string, CanvasStepSnapshot>;
    }
  | {
      status: 'cancelled';
      steps: Record<string, CanvasStepSnapshot>;
    };

/**
 * Native deterministic topological DAG runner for canvas skill graphs.
 * Deterministic topological DAG runner for canvas skill graphs.
 */
export function createCanvasWorkflow(
  graph: CanvasWorkflow,
  executeStage: CanvasStageRunner,
) {
  const ordered = structuredClone(
    orderCanvasNodes(canvasWorkflowSchema.parse(graph)),
  );
  const runs = new Map<string, { steps: Record<string, CanvasStepSnapshot> }>();
  return {
    id: 'canvas-skill-workflow' as const,
    async getWorkflowRunById(runId: string) {
      return runs.get(runId);
    },
    async createRun(options?: { runId?: string }) {
      const controller = new AbortController();
      return {
        async cancel(): Promise<void> {
          controller.abort();
        },
        async start(params: {
          inputData: { runId: string };
        }): Promise<CanvasWorkflowRunOutcome> {
          const { runId } = workflowInput.parse(params.inputData);
          const steps: Record<string, CanvasStepSnapshot> = Object.create(null);
          runs.set(options?.runId ?? runId, { steps });
          const byNodeId = new Map<string, CanvasStageResult>();
          for (const node of ordered) {
            if (controller.signal.aborted) {
              return { status: 'cancelled', steps };
            }
            const stepId = canvasStageStepId(node.id);
            const upstream = node.after.map((depId) => {
              const res = byNodeId.get(depId);
              if (!res) {
                throw new Error(`Missing upstream output for node: ${depId}`);
              }
              return res;
            });
            try {
              const raw = await executeStage(node, upstream, controller.signal);
              if (controller.signal.aborted) {
                return { status: 'cancelled', steps };
              }
              const parsed = resultSchema.parse(raw);
              if (parsed.nodeId !== node.id || parsed.title !== node.title) {
                throw new Error(
                  `Artifact does not match canvas node: ${node.id}`,
                );
              }
              byNodeId.set(node.id, parsed);
              steps[stepId] = { status: 'success', output: parsed };
            } catch (error: unknown) {
              if (controller.signal.aborted) {
                return { status: 'cancelled', steps };
              }
              steps[stepId] = { status: 'failed' };
              return {
                status: 'failed',
                error:
                  error instanceof Error ? error : new Error(String(error)),
                steps,
              };
            }
          }
          return {
            status: 'success',
            result: {
              results: ordered.map((node) => byNodeId.get(node.id)!),
            },
            steps,
          };
        },
      };
    },
  };
}
