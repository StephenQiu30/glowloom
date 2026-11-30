import { createHash } from 'node:crypto';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { pinnedSkillSchema } from '../skills/loader.js';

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
const workflowOutput = z.object({ results: z.array(resultSchema) });

export type CanvasStageRunner = (
  stage: CanvasStage,
  upstream: CanvasStageResult[],
  signal: AbortSignal,
) => Promise<CanvasStageResult>;

// Keep user-defined IDs out of Mastra's object keys and preserve identity on reorder.
export function canvasStageStepId(nodeId: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(nodeId))
    .digest('hex');
  return `canvas-stage-${digest}`;
}

export function createCanvasWorkflow(
  graph: CanvasWorkflow,
  executeStage: CanvasStageRunner,
) {
  const ordered = orderCanvasNodes(canvasWorkflowSchema.parse(graph));
  const workflow = createWorkflow({
    id: 'canvas-skill-workflow',
    inputSchema: workflowInput,
    outputSchema: workflowOutput,
  });
  for (const node of ordered) {
    const dependencies = node.after.map(canvasStageStepId);
    workflow.then(
      createStep({
        id: canvasStageStepId(node.id),
        description: node.title,
        inputSchema: z.unknown(),
        outputSchema: resultSchema,
        execute: async ({ getStepResultAsync, abortSignal }) => {
          abortSignal.throwIfAborted();
          // Serial execution orders side effects; only declared edges carry content.
          const inputs = await Promise.all(
            dependencies.map((id) => getStepResultAsync<CanvasStageResult>(id)),
          );
          const result = resultSchema.parse(
            await executeStage(node, inputs, abortSignal),
          );
          if (result.nodeId !== node.id || result.title !== node.title) {
            throw new Error(`Artifact does not match canvas node: ${node.id}`);
          }
          return result;
        },
      }),
    );
  }

  return workflow
    .then(
      createStep({
        id: 'collect-results',
        inputSchema: z.unknown(),
        outputSchema: workflowOutput,
        execute: async ({ getStepResultAsync }) => ({
          results: await Promise.all(
            ordered.map((node) =>
              getStepResultAsync<CanvasStageResult>(canvasStageStepId(node.id)),
            ),
          ),
        }),
      }),
    )
    .commit();
}
