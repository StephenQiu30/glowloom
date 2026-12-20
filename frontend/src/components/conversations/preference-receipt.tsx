"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import {
  deleteAgentMemoryPreference,
  listAgentMemoryPreferences,
} from "@/api/agent";
import { Button } from "@/components/ui/button";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";
import type { ConversationMemoryUpdate } from "./conversation-state";

export function PreferenceReceipt({
  projectID,
  update,
  onOpen,
}: {
  projectID: string;
  update: ConversationMemoryUpdate;
  onOpen?: () => void;
}) {
  const { preference: pref, action } = update;
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  // An old message describes a past decision. Only the current matching
  // revision can offer Undo. The dialog shares this query and cache.
  const { data, error, mutate } = useSWR(
    action === "saved" ? ["agent-memory-preferences", projectID] : null,
    ([, pid]) => listAgentMemoryPreferences({ pid }),
    { shouldRetryOnError: false, revalidateOnMount: true },
  );
  const original = (
    pref.scope === "project"
      ? data?.project_preferences
      : data?.actor_preferences
  )?.find((row) => row.id === pref.id);
  const current = !!(
    original &&
    !error &&
    original.updated_at &&
    original.updated_at === pref.updated_at &&
    original.pref_value === pref.pref_value &&
    original.pref_key === pref.pref_key &&
    original.scope === pref.scope
  );
  async function undo() {
    if (!current || busy.current || !pref.updated_at) return;
    busy.current = true;
    setNotice("");
    setPending(true);
    try {
      const result = await deleteAgentMemoryPreference({
        pid: projectID,
        prefId: pref.id,
        expected_updated_at: pref.updated_at,
      });
      if (result.id !== pref.id || !result.deleted)
        throw new Error("偏好已变更，请在个人偏好中核对。");
    } catch (cause) {
      setNotice(
        cause instanceof RequestError && cause.status === 409
          ? "偏好已变更，本次撤销未生效。"
          : readErrorMessage(cause),
      );
    } finally {
      await mutate().catch(() => undefined);
      busy.current = false;
      setPending(false);
    }
  }
  const label = pref.scope === "project" ? "本项目个人偏好" : "全局个人偏好";
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
    >
      <span className="break-words">
        {action === "deleted"
          ? `已遗忘偏好「${pref.pref_key}」`
          : error || !pref.updated_at
            ? "请在个人偏好中核对当前设置"
            : !data
              ? "正在核对个人偏好…"
              : !original
                ? `已遗忘偏好「${pref.pref_key}」`
                : !current
                  ? `偏好「${pref.pref_key}」已更新`
                  : `已记住${label}「${pref.pref_key}」 ${pref.pref_value}`}
      </span>
      {current && (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => void undo()}
        >
          {pending ? "撤销中…" : "撤销"}
        </Button>
      )}
      {onOpen && (
        <Button size="sm" variant="ghost" onClick={onOpen}>
          管理偏好
        </Button>
      )}
      {notice && <span role="alert">{notice}</span>}
    </div>
  );
}
