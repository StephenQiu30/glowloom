// Adapted from basketikun/infinite-canvas @ 1eff1c6, packages/shared/src/canvas/schema/canvas.ts
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import {z} from 'zod';
export enum CanvasNodeType {
  Image = 'image',
  Text = 'text',
  Video = 'video',
  Audio = 'audio',
  Group = 'group',
}
export type CanvasNodeTypeId = CanvasNodeType | (string & {});
export const positionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type Position = z.infer<typeof positionSchema>;

// Generation parameters and media records belong to the host. Only the fields
// interpreted by the document operations have a reserved meaning here.
// Props cross JSON and Yjs boundaries. Reject cycles and values that would
// silently change meaning or disappear while serializing a document.
function jsonValue(value: unknown, parents = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || parents.has(value) || parents.size >= 100)
    return false;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return false;
  parents.add(value);
  const valid = Array.isArray(value)
    ? Array.from(value).every(item => jsonValue(item, parents))
    : Object.entries(value).every(
        ([key, item]) => key !== '__proto__' && jsonValue(item, parents),
      );
  parents.delete(value);
  return valid;
}
export const nodeMetadataSchema = z
  .object({
    groupId: z.string().min(1).optional(),
    prompt: z.string().optional(),
    composerContent: z.string().optional(),
  })
  .passthrough()
  .refine(
    props =>
      Object.entries(props).every(([key, value]) => {
        return (key === 'groupId' && value === undefined) || jsonValue(value);
      }),
    'Shape properties must be JSON values',
  );
export type CanvasNodeMetadata = z.infer<typeof nodeMetadataSchema>;
export const canvasNodeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  title: z.string(),
  position: positionSchema,
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  metadata: nodeMetadataSchema.optional(),
});
export type CanvasNodeData = z.infer<typeof canvasNodeSchema>;
export const connectionSchema = z.object({
  id: z.string().min(1),
  fromNodeId: z.string(),
  toNodeId: z.string(),
});
export type CanvasConnection = z.infer<typeof connectionSchema>;
export const canvasGraphSchema = z.object({
  nodes: z.array(canvasNodeSchema),
  connections: z.array(connectionSchema),
});
export type CanvasGraph = z.infer<typeof canvasGraphSchema>;
