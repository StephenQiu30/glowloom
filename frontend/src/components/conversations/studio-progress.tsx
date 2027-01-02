"use client";

import { Typeset } from "@/components/ui/typeset";
import { useStudioEvents } from "./use-studio-events";
import useSWR, { useSWRConfig } from "swr";
import { useCallback } from "react";
import { listProjectOperations } from "@/api/operations";
import { getScriptWorkspace } from "@/api/script";
import { queryScriptOccurrences } from "@/api/scriptOccurrence";
import { liveReadRetry } from "@/lib/read-error";

const pending = new Set([
  "confirmed",
  "submitting",
  "submitted",
  "succeeded",
  "ingesting",
  "cancelling",
]);

async function readTasks(pid: string, canvas?: string) {
  const { items } = await listProjectOperations({
    pid,
    canvas_id: canvas,
    limit: 12,
  });
  if (
    !items ||
    items.some(
      (t) =>
        t.project_id !== pid ||
        !t.status ||
        (canvas && t.source?.canvas_id !== canvas),
    )
  )
    throw new Error("invalid_receipt");
  const counts = {
    active: 0,
    failed: 0,
    completed: 0,
    check: 0,
    cancelling: 0,
  };
  for (const task of items) {
    const state = task.status!;
    if (state === "failed") counts.failed++;
    else if (state === "completed") counts.completed++;
    else if (["manual", "unknown", "reconciling"].includes(state))
      counts.check++;
    else if (
      state === "cancelling" ||
      (pending.has(state) && task.cancel_requested)
    )
      counts.cancelling++;
    else if (pending.has(state)) counts.active++;
  }
  return counts;
}

async function readCoverage(pid: string) {
  const { state } = await getScriptWorkspace({ pid });
  if (state?.project_id !== pid) throw new Error("invalid_receipt");
  if (!state.adopted_version_id)
    return {
      version: null,
      text: state.draft_version_id ? "剧本待采用" : null,
    };
  const page = await queryScriptOccurrences({ pid }, { queue: true, limit: 1 });
  const c = page.coverage;
  if (
    page.script_version_id !== state.adopted_version_id ||
    !c ||
    c.scenes == null ||
    c.verified == null
  )
    throw new Error("invalid_receipt");
  return {
    version: page.script_version_id,
    emptyStructure: !c.scenes && !c.failed && !c.unassigned,
    text: [
      c.scenes > 0 && `全剧已核对 ${c.verified}/${c.scenes} 场`,
      c.missing_structures?.length &&
        `${c.missing_structures.length} 集待确认分场`,
      c.failed && `${c.failed} 场核对失败`,
      c.unassigned && `${c.unassigned} 行未归场`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export function StudioProgress({
  owner,
  pid,
  canvas,
  active,
  hasManuscript,
}: {
  owner: string;
  pid: string;
  canvas?: string;
  active: boolean;
  hasManuscript?: boolean;
}) {
  const tasks = useSWR(
    [owner, pid, canvas, "studio-tasks"],
    () => readTasks(pid, canvas),
    {
      refreshInterval: (data) =>
        active || data?.active || data?.cancelling || data?.check
          ? 5000
          : 30000,
      ...liveReadRetry,
    },
  );
  const book = useSWR(
    [owner, pid, "studio-coverage"],
    () => readCoverage(pid),
    {
      refreshInterval: 60000,
      ...liveReadRetry,
    },
  );
  const { mutate } = useSWRConfig();
  const refreshCoverage = book.mutate;
  const reconcile = useCallback(async () => {
    await Promise.allSettled([
      refreshCoverage(),
      mutate([owner, pid, "script-workspace"]),
      mutate(
        (key) =>
          Array.isArray(key) &&
          key[0] === owner &&
          key[1] === pid &&
          (key[3] === "episode-split" ||
            key[3] === "episode-production" ||
            key[2] === "script-imports"),
      ),
    ]);
  }, [refreshCoverage, mutate, owner, pid]);
  const stream = useStudioEvents(owner, pid, canvas, tasks.mutate, reconcile);
  if (stream?.denied) return <Typeset role="status">制作状态暂不可用</Typeset>;
  const t = tasks.data;
  const statuses =
    t &&
    [
      t.active && `${t.active} 进行中`,
      t.cancelling && `${t.cancelling} 取消中`,
      t.check && `${t.check} 待核对`,
      t.failed && `${t.failed} 失败`,
      t.completed && `${t.completed} 已完成`,
    ]
      .filter(Boolean)
      .join(" · ");
  const summary = [
    !book.error &&
      stream?.parsed &&
      stream.parsed.version === book.data?.version &&
      stream.parsed.text,
    book.error
      ? "剧本进度暂不可用"
      : hasManuscript && book.data?.emptyStructure
        ? null
        : book.data?.text,
    tasks.error
      ? "制作进度暂不可用"
      : statuses && `${canvas ? "本画布" : "项目"}最近 12 笔内 · ${statuses}`,
  ]
    .filter(Boolean)
    .join(" ｜ ");
  return summary ? (
    <Typeset variant="caption" className="shrink-0 px-3 py-1 leading-5">
      {summary}
    </Typeset>
  ) : null;
}
