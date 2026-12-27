import { useState } from "react";
import type {
  CanvasMentionContext,
  CanvasMentionSource,
} from "@/components/generation/reference-source";
import type { ConversationRun } from "./conversation-state";

import type { ShotField } from "./shot-fields";
type Task = "review" | ShotField | "produce";
interface DraftContext {
  owner: string;
  selection: readonly string[];
  pinned: CanvasMentionSource[];
  excluded: string[];
  task?: Task;
  production?: Pick<
    CanvasMentionContext,
    "canvasID" | "revision" | "commitSeq"
  >;
}

// A shot edit requires an actual delivery receipt, not a title resembling a shot.
function deliveredShot(
  runs: Record<string, ConversationRun>,
  canvasID: string,
  id: string,
) {
  return Object.values(runs).some(({ snapshot }) =>
    snapshot.events?.some((event) => {
      const delivery = event.payload.canvas_draft;
      return (
        event.event_type === "run.completed" &&
        delivery?.canvas_id === canvasID &&
        (delivery.status === "written" || delivery.status === "reused") &&
        Array.isArray(delivery.nodes) &&
        delivery.nodes.some(
          (n: { kind?: string; node_id?: string } | null) =>
            n?.kind === "shot" && n.node_id === id,
        )
      );
    }),
  );
}

export function useCanvasDraftReferences(
  owner: string,
  selection: readonly string[] | undefined,
  canvas: CanvasMentionContext | undefined,
  runs: Record<string, ConversationRun>,
) {
  const [stored, set] = useState<DraftContext>({
    owner,
    selection: [],
    pinned: [],
    excluded: [],
  });
  if (!selection || !canvas) return;
  // Only an actual selection change releases an exclusion. Presence and saves
  // can replace the node array without changing what this author selected.
  const same = stored.owner === owner;
  const changed =
    !same ||
    selection.length !== stored.selection.length ||
    selection.some((id, index) => id !== stored.selection[index]);
  const state: DraftContext = changed
    ? {
        owner,
        selection,
        excluded: [],
        pinned: same ? stored.pinned : [],
        task: same ? stored.task : undefined,
        production: same ? stored.production : undefined,
      }
    : stored;
  if (changed) set(state);

  const index = new Map(canvas.nodes.map((n) => [n.id, n]));
  const attached = new Map(state.pinned.map((n) => [n.id, n]));
  if (!state.task) {
    for (const id of selection) {
      const node = index.get(id);
      if (node && !attached.has(id) && !state.excluded.includes(id))
        attached.set(id, node);
    }
  }
  // An explicit @ can name the same node again. Keep its position in the
  // text. Only the submitted list of authorized IDs is deduplicated.
  const nodes = [...attached.values()];
  const invalid = nodes.find(
    (n) =>
      !index.has(n.id) ||
      (n.version !== undefined && n.version !== index.get(n.id)?.version),
  );
  const isShot = (node: CanvasMentionSource) =>
    deliveredShot(runs, canvas.canvasID, node.id);
  const shot = nodes.length > 0 && nodes.length <= 20 && nodes.every(isShot);
  const canProduce =
    nodes.length >= 2 &&
    nodes.length <= 20 &&
    nodes.every(isShot) &&
    /^[1-9]\d*$/.test(canvas.commitSeq) &&
    /^[1-9]\d*$/.test(canvas.revision);
  const productionChanged =
    !!state.task &&
    state.task !== "review" &&
    (!(state.task === "produce" ? canProduce : shot) ||
      state.production?.canvasID !== canvas.canvasID ||
      state.production.revision !== canvas.revision ||
      state.production.commitSeq !== canvas.commitSeq);
  const error = invalid
    ? index.has(invalid.id)
      ? `“${invalid.title}”的内容已变化，请移除后重新选择。`
      : `“${invalid.title}”已删除，请移除该引用。`
    : nodes.length > 32
      ? "每次最多引用 32 个画布节点，请缩小选区。"
      : nodes.length && (!canvas.synced || !canvas.revision)
        ? "等待画布同步后即可发送节点引用。"
        : productionChanged
          ? "分镜选区已变化，请返回普通对话后重新选择。"
          : undefined;
  return {
    nodes,
    shot,
    canProduce,
    error,
    invalidID: invalid?.id,
    task: state.task,
    editShot(id: string, field: ShotField) {
      const node = index.get(id);
      if (
        !node?.textNode ||
        !isShot(node) ||
        !canvas.synced ||
        error ||
        state.task ||
        (node.shotFields && !node.shotFields.includes(field)) ||
        !canvas.revision ||
        !canvas.commitSeq ||
        nodes.some((n) => n.id !== id)
      )
        return;
      set({
        ...state,
        pinned: [node],
        task: field,
        production: {
          canvasID: canvas.canvasID,
          revision: canvas.revision,
          commitSeq: canvas.commitSeq,
        },
      });
    },
    updatePins(hasDraft: boolean) {
      if (state.task) return;
      if (!hasDraft) {
        if (state.pinned.length) set({ ...state, pinned: [] });
        return;
      }
      if (
        nodes.length &&
        nodes.some((n) => !state.pinned.some((p) => p.id === n.id))
      )
        set({ ...state, pinned: nodes });
    },
    remove(id: string) {
      set({
        ...state,
        task: undefined,
        production: undefined,
        pinned: state.pinned.filter((n) => n.id !== id),
        excluded: [...state.excluded, id],
      });
    },
    choose(task: Task | undefined) {
      if (
        task &&
        (error ||
          !nodes.length ||
          (task !== "produce" &&
            task !== "review" &&
            nodes.some((n) => n.shotFields && !n.shotFields.includes(task))) ||
          (task === "produce" ? !canProduce : task !== "review" && !shot))
      )
        return;
      set({
        ...state,
        task,
        pinned: nodes,
        production:
          task && task !== "review"
            ? {
                canvasID: canvas.canvasID,
                revision: canvas.revision,
                commitSeq: canvas.commitSeq,
              }
            : undefined,
      });
    },
    clear() {
      set({ owner, selection, pinned: [], excluded: [...selection] });
    },
    selection:
      state.task && nodes.length
        ? {
            canvas_id: canvas.canvasID,
            revision: canvas.revision,
            commit_seq: canvas.commitSeq,
            node_ids: nodes.map((n) => n.id),
          }
        : undefined,
  };
}
export type CanvasDraftReferences = NonNullable<
  ReturnType<typeof useCanvasDraftReferences>
>;
