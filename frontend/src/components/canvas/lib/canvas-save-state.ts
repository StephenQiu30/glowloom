import type { YjsView } from "../yjs-live-session";

type SaveView = Pick<
  YjsView,
  | "connected"
  | "dirty"
  | "unsafeToLeave"
  | "migration"
  | "recoveryRemaining"
  | "phase"
  | "openingCount"
> & {
  recovery: readonly unknown[];
  dto: Pick<API.DocumentDTO, "revision"> | null;
};

/** Keep the top bar and the assistant's reference gate on the same accepted baseline. */
export function canvasSaveState(view: SaveView, revision: string) {
  if (!view.connected)
    return {
      state: "offline",
      label:
        view.dirty && view.phase === "保存结果未确认"
          ? view.phase
          : "连接已断开",
    } as const;
  if (view.openingCount)
    return {
      state: "pending",
      label: view.dirty ? "移动待保存" : `正在载入 ${view.openingCount} 个节点`,
    } as const;
  if (view.migration)
    return { state: "pending", label: "等待启用协作" } as const;
  if (view.recovery.length || view.recoveryRemaining)
    return { state: "pending", label: "有待恢复草稿" } as const;
  if (
    view.dirty ||
    view.unsafeToLeave ||
    !revision ||
    view.dto?.revision !== revision
  )
    return {
      state: "pending",
      label:
        view.dirty && view.phase && view.phase !== "已保存"
          ? view.phase
          : "等待保存确认",
    } as const;
  return { state: "synced", label: "已保存" } as const;
}
