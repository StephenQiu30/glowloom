import {
  type canvasContentChanges,
  canvasRevision,
  verifyScene,
  verifySceneEdit,
  type CanvasSceneChange,
} from '@/modules/tool-calling/canvas-receipt.helper.js';
import {
  asRecord,
  canvasReadData,
  type UnknownRecord,
} from '@/modules/tool-calling/canvas-read-projection.helper.js';

export interface CanvasSceneAppliedEvent {
  change?: CanvasSceneChange;
  canvasId: string;
  focusNodeId?: string;
  createdNodeIds: string[];
  createdCount: number;
  revision?: number;
  bounds?: Record<string, unknown>;
}

export interface VerifyAndEmitSceneParams {
  parsedReceipt: UnknownRecord & {canvas_id: string};
  effectiveNodes: unknown;
  edit?: ReturnType<typeof canvasContentChanges>;
  requiresVerification: boolean;
  inspectedCanvas?: string | undefined;
  priorRevision?: number | undefined;
  priorSequence?: number | undefined;
  nextRevision?: number | undefined;
  inspectExecute?:
    | ((input: Record<string, unknown>, context?: unknown) => Promise<unknown>)
    | undefined;
  reserveInspectStep: () => Promise<void>;
  signal?: AbortSignal | undefined;
  onCanvasSceneApplied?:
    ((event: CanvasSceneAppliedEvent) => Promise<void> | void) | undefined;
  confirmScene?: unknown;
}

export async function verifyAndEmitSceneApplied(
  params: VerifyAndEmitSceneParams,
): Promise<{inspectedSeq?: number | undefined}> {
  const {
    parsedReceipt,
    effectiveNodes,
    edit,
    requiresVerification,
    inspectedCanvas,
    priorRevision,
    priorSequence,
    nextRevision,
    inspectExecute,
    reserveInspectStep,
    signal,
    onCanvasSceneApplied,
    confirmScene,
  } = params;

  let change: CanvasSceneChange | undefined;
  let updatedSeq: number | undefined;
  if (requiresVerification) {
    if (!inspectExecute || parsedReceipt.canvas_id !== inspectedCanvas) {
      throw new Error('canvas_scene_unconfirmed');
    }
    const readNodes = async (ids: string[]) => {
      await reserveInspectStep();
      return canvasReadData(
        await inspectExecute(
          {
            canvas_id: parsedReceipt.canvas_id,
            node_ids: ids,
            include_edges: false,
          },
          {abortSignal: signal},
        ),
      );
    };
    if (edit) {
      if (priorRevision === undefined || priorSequence === undefined) {
        throw new Error('canvas_scene_unconfirmed');
      }
      change = await verifySceneEdit(
        parsedReceipt,
        edit,
        priorRevision,
        priorSequence,
        readNodes,
      );
    } else {
      change = await verifyScene(parsedReceipt, effectiveNodes, readNodes);
    }
    updatedSeq = canvasRevision(parsedReceipt.commit_seq);
  }

  const editedNode =
    change?.kind === 'update' ? change.targets[0]!.node_id : undefined;
  const createdNodes =
    !editedNode && Array.isArray(parsedReceipt.created_nodes)
      ? parsedReceipt.created_nodes
          .map(item => asRecord(item)?.node_id)
          .filter((id): id is string => typeof id === 'string')
      : [];
  const focusNodeId =
    editedNode ??
    (typeof parsedReceipt.focus_node_id === 'string' &&
    parsedReceipt.focus_node_id !== '00000000-0000-0000-0000-000000000000'
      ? parsedReceipt.focus_node_id
      : createdNodes[0]);
  const createdCount =
    !editedNode && typeof parsedReceipt.created_count === 'number'
      ? parsedReceipt.created_count
      : createdNodes.length;
  const bounds = !editedNode && asRecord(parsedReceipt.bounds);

  await onCanvasSceneApplied?.({
    ...(change ? {change} : {}),
    canvasId: parsedReceipt.canvas_id,
    ...(focusNodeId ? {focusNodeId} : {}),
    createdNodeIds: createdNodes,
    createdCount,
    ...(nextRevision !== undefined ? {revision: nextRevision} : {}),
    ...(bounds ? {bounds} : {}),
  });
  if (typeof confirmScene === 'function') confirmScene(createdCount);

  return {inspectedSeq: updatedSeq};
}
