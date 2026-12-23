import type { CanvasPeer, DurableReceipt } from "@glowloom/canvas";
import type { PositionDelta } from "./lib/canvas-projection";
export type CanvasEditorCapacity = {
  count: number;
  limit: number;
  waiting: boolean;
  mediaFit?: number;
};
export type YjsPeer = CanvasPeer & {
  updatedAt: string;
  joinedAt?: string;
  operation?: { nodeId: string; seq: number };
};

export type State = {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  state: string;
  graphHash: string;
  document: API.DocumentDTO;
};
export type YjsVersion = {
  id: string;
  epoch: string;
  revision: string;
  createdAt: string;
  reason: string;
};
type YjsDelta = {
  positions?: PositionDelta[];
  commitSeq: string;
  fromRevision: string;
  graphHash: string;
  update: string;
  document: API.DocumentDTO & {
    revision: string;
    nodes: API.NodeDTO[];
    edges: API.Edge[];
  };
  removedNodes?: string[];
  removedEdges?: string[];
};
export type YjsDeltaBatch = {
  epoch: string;
  fromSeq: string;
  updates: YjsDelta[];
};
export type SceneOpening = Pick<
  State,
  "epoch" | "commitSeq" | "graphHash" | "document"
> & {
  count: number;
  movable: boolean;
};
export type Packet = {
  opening?: SceneOpening;
  yjs_delta?: YjsDeltaBatch;
  presence?: YjsPeer[];
  editor_capacity?: CanvasEditorCapacity;
  yjs_versions?: YjsVersion[];
  document?: API.DocumentDTO;
  type: string;
  yjs_state?: State;
  yjs_receipt?: DurableReceipt & { status: string; code?: string };
  actor_id?: string;
  op_id?: string;
  permissions?: API.Permissions;
  status?: number;
  code?: string;
};
export const isAccessRevocation = (packet: Packet) =>
  packet.type === "error" && (packet.status === 403 || packet.status === 404);
export function readPacket(data: string): Packet {
  const value: unknown = JSON.parse(data);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("协作消息无效");
  const packet = value as Record<string, unknown>;
  if (
    typeof packet.type !== "string" ||
    !packet.type ||
    [packet.actor_id, packet.op_id, packet.code].some(
      (field) => field !== undefined && typeof field !== "string",
    ) ||
    (packet.status !== undefined && !Number.isInteger(packet.status))
  )
    throw new Error("协作消息无效");
  return packet as Packet;
}
export function revisionString(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,18})$/.test(value);
}
export function packetWritePermission(
  packet: Packet,
  config: { canvasID: string; projectID: string },
): boolean | undefined {
  if (packet.type === "error") {
    if (
      packet.status === 401 ||
      (packet.status === 409 && packet.code === "canvas_read_only")
    )
      return false;
    return;
  }
  if (packet.type === "heartbeat") return packet.permissions?.write === true;
  if (packet.type === "yjs_delta" || packet.type === "yjs_resume") {
    const batch = packet.yjs_delta;
    if (
      !batch ||
      typeof batch.epoch !== "string" ||
      !revisionString(batch.fromSeq) ||
      !Array.isArray(batch.updates) ||
      (packet.type === "yjs_delta" && batch.updates.length === 0) ||
      batch.updates.length > 64
    )
      throw new Error("画布协作增量无效");
    for (const delta of batch.updates) {
      if (
        delta?.document?.id !== config.canvasID ||
        delta.document.project_id !== config.projectID ||
        !revisionString(delta.commitSeq) ||
        !revisionString(delta.fromRevision) ||
        !revisionString(delta.document.revision) ||
        typeof delta.graphHash !== "string" ||
        !delta.graphHash ||
        typeof delta.update !== "string" ||
        !delta.update ||
        ![delta.document.nodes, delta.document.edges].every(
          (items) =>
            Array.isArray(items) &&
            items.every((item) => typeof item?.id === "string" && item.id),
        ) ||
        (delta.positions !== undefined &&
          (!Array.isArray(delta.positions) ||
            delta.positions.length < 1 ||
            delta.positions.length > 32 ||
            !!(
              delta.document.nodes.length ||
              delta.document.edges.length ||
              delta.removedNodes?.length ||
              delta.removedEdges?.length
            ) ||
            delta.positions.some(
              (change) =>
                typeof change?.id !== "string" ||
                !change.id ||
                [change.before, change.after].some(
                  (point) =>
                    !Number.isFinite(point?.x) || !Number.isFinite(point?.y),
                ),
            ))) ||
        ![delta.removedNodes, delta.removedEdges].every(
          (ids) =>
            ids === undefined ||
            (Array.isArray(ids) &&
              ids.every((id) => typeof id === "string" && id)),
        )
      )
        throw new Error("画布协作增量无效");
    }
    if (packet.type === "yjs_resume") return packet.permissions?.write === true;
    return batch.updates.at(-1)?.document.permissions?.write === true;
  }
  if (
    packet.type !== "yjs_snapshot" &&
    packet.type !== "yjs_migration_required"
  )
    return;
  const state = packet.yjs_state;
  if (
    state?.documentId !== config.canvasID ||
    state.document?.id !== config.canvasID ||
    state.document.project_id !== config.projectID ||
    typeof state.commitSeq !== "string" ||
    !/^(0|[1-9]\d*)$/.test(state.commitSeq)
  )
    throw new Error("画布协作身份无效");
  return state.document.permissions?.write === true;
}
