import { canvasUndoManager } from "@glowloom/canvas";

import { reconcileTimelineConnections } from "@/components/canvas-editor/lib/canvas-timeline-connections.ts";
import type * as Y from "yjs";

import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json.ts";

import {
  readTimeline,
  type Timeline,
} from "@/components/canvas-editor/timeline/timeline-model.ts";

import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { withNodeConfig } from "@/components/canvas/lib/canvas-node-projection";
const timelineFingerprint = (value: API.TimelineConfig | undefined) => {
  if (!value) return canvasGraphFingerprint(null);
  return canvasGraphFingerprint({
    ...value,
    imported_assets: [
      ...new Set([
        ...(value.imported_assets ?? []),
        ...(value.clips ?? []).flatMap((clip) =>
          clip.asset_id ? [clip.asset_id] : [],
        ),
      ]),
    ],
    clips: value.clips?.map((clip) => ({
      ...clip,
      asset_id: clip.asset_id ?? null,
      node_id: clip.node_id ?? null,
      source_duration_ms: clip.source_duration_ms ?? null,
      crop: clip.crop ?? null,
    })),
  });
};
export class TimelineEdits {
  constructor(
    private readonly host: {
      document: () => CanvasEditorState | null;
      editable: (state: CanvasEditorState) => boolean;
      commit: (state: CanvasEditorState) => void;
      canvasID: () => string;
      waitForSaved: (check: () => void) => Promise<API.DocumentDTO>;
      confirmed: (dto: API.DocumentDTO) => boolean;
      doc: () => Y.Doc | undefined;
      applyHistory: (m: Y.UndoManager | null, d: "undo" | "redo") => void;
    },
  ) {}
  get editing() {
    return this.editingTimeline !== null;
  }
  private timelineUndoManagers = new Map<string, Y.UndoManager>();
  private editingTimeline: string | null = null;
  resetHistory() {
    for (const manager of this.timelineUndoManagers.values()) manager.destroy();
    this.timelineUndoManagers.clear();
    this.editingTimeline = null;
  }
  private timelineUndoManager(nodeID: string) {
    let manager = this.timelineUndoManagers.get(nodeID);
    const doc = this.host.doc();
    if (!manager && doc) {
      manager = canvasUndoManager(doc);
      const owned = manager;
      manager.captureTransaction = (transaction) =>
        this.editingTimeline === nodeID || transaction.origin === owned;
      this.timelineUndoManagers.set(nodeID, manager);
    }
    return manager;
  }
  historyState = (nodeID: string) => {
    const manager = this.timelineUndoManagers.get(nodeID);
    return { canUndo: !!manager?.canUndo(), canRedo: !!manager?.canRedo() };
  };
  history = (nodeID: string, direction: "undo" | "redo") => {
    if (
      !this.host
        .document()
        ?.nodes.some((node) => node.id === nodeID && node.type === "timeline")
    )
      return;
    this.host.applyHistory(
      this.timelineUndoManagers.get(nodeID) ?? null,
      direction,
    );
  };
  private drafts = new Map<string, Timeline>();
  read = (nodeID: string) => {
    const value = this.drafts.get(nodeID);
    return value ? structuredClone(value) : null;
  };
  discard = (nodeID: string) => {
    this.drafts.delete(nodeID);
  };
  change = (nodeID: string, input: Timeline, expected: Timeline) => {
    const timeline = readTimeline(input);
    try {
      const graph = this.host.document();
      const node = graph?.nodes.find((item) => item.id === nodeID);
      if (
        !graph ||
        node?.type !== "timeline" ||
        !node?.serviceData?.config?.timeline ||
        !this.host.editable(graph)
      )
        throw new Error("时间线当前不可编辑，请结束其他编辑或恢复连接权限");
      if (
        timelineFingerprint(node.serviceData.config.timeline) !==
        timelineFingerprint(expected)
      )
        throw new Error("时间线已由其他协作者修改，请检查最新内容后重试");
      if (timelineFingerprint(timeline) === timelineFingerprint(expected)) {
        this.drafts.delete(nodeID);
        return;
      }
      const manager = this.timelineUndoManager(nodeID);
      manager?.stopCapturing();
      this.editingTimeline = nodeID;
      try {
        this.host.commit(
          reconcileTimelineConnections(
            withNodeConfig(graph, nodeID, { timeline }),
          ),
        );
      } finally {
        this.editingTimeline = null;
        manager?.stopCapturing();
      }
      if (
        timelineFingerprint(
          this.host.document()?.nodes.find((item) => item.id === nodeID)
            ?.serviceData?.config?.timeline,
        ) !== timelineFingerprint(timeline)
      )
        throw new Error("时间线未能写入，请检查保存状态");
      this.drafts.delete(nodeID);
    } catch (cause) {
      // Keep rejected intent in the canvas session so closing the workspace does not lose it.
      this.drafts.set(nodeID, timeline);
      throw cause;
    }
  };
  prepare = async (
    nodeID: string,
  ): Promise<
    Required<
      Pick<API.MediatoolCreateInput, "canvas_id" | "node_id" | "revision">
    >
  > => {
    if (this.drafts.has(nodeID)) throw new Error("请先处理保留的时间线编辑");
    const current = this.host
      .document()
      ?.nodes.find((node) => node.id === nodeID)?.serviceData?.config?.timeline;
    const timeline = readTimeline(current);
    if (!timeline.clips.length) throw new Error("请先添加素材");
    const fingerprint = timelineFingerprint(current);
    const check = () => {
      if (this.drafts.has(nodeID)) throw new Error("请先处理保留的时间线编辑");
      if (
        timelineFingerprint(
          this.host.document()?.nodes.find((node) => node.id === nodeID)
            ?.serviceData?.config?.timeline,
        ) !== fingerprint
      )
        throw new Error("时间线已变化，请重新导出");
    };
    const dto = await this.host.waitForSaved(check);
    check();
    const revision = Number(dto.revision);
    if (
      !this.host.confirmed(dto) ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      timelineFingerprint(
        dto.nodes?.find((node) => node.id === nodeID)?.config?.timeline,
      ) !== fingerprint
    )
      throw new Error("时间线的保存版本尚未确认");
    return { canvas_id: this.host.canvasID(), node_id: nodeID, revision };
  };
}
