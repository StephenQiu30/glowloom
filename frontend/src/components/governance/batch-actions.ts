import { accountActionRestriction } from "./action-restrictions";
import { executeUserBatch } from "@/api/identity";
import { submitBatch, recoverAccounts, type BatchPage } from "./batch-request";
import type { BatchAction } from "./use-batch-operation";
export function userBatchAction(
  kind: "enable" | "disable" | "revoke_sessions" | "delete",
  actorID: string,
  page?: BatchPage<API.PlatformUserPageView>,
): BatchAction<API.PlatformUserView> {
  const titles = {
    enable: "启用账号",
    disable: "禁用账号",
    delete: "删除账号",
    revoke_sessions: "撤销会话",
  };
  return {
    title: titles[kind],
    effect:
      kind === "delete"
        ? "删除后，账号无法恢复。作品会保留。"
        : kind === "disable"
          ? "禁用后无法登录，可随时重新启用。"
          : kind === "enable"
            ? "恢复账号访问资格，不恢复旧会话或自动解冻团队。"
            : "撤销所选账号全部会话，用户需要重新登录。",
    reason: kind !== "disable" && kind !== "delete",
    password: kind !== "disable" && kind !== "delete",
    compact: kind === "disable" || kind === "delete",
    destructive: kind === "delete",
    label: (r) => `${r.display_name} · ${r.email}`,
    prepare: async (row) => ({
      row,
      skip:
        row.id === actorID
          ? "不能对当前管理员账号执行批量操作"
          : row.batch_actions?.includes(kind)
            ? undefined
            : accountActionRestriction(row.batch_blocked?.[kind]),
    }),
    execute: async (entries, reason, signal, password) => {
      await submitBatch(
        executeUserBatch,
        kind,
        entries,
        signal,
        page,
        reason,
        password,
      );
      return { message: kind === "delete" ? "账号已删除" : "操作已完成" };
    },
    recover: (entries, signal) => recoverAccounts(kind, entries, signal, page),
  };
}
