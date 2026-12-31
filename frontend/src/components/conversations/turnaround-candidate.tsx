"use client";

import { Typeset } from "@/components/ui/typeset";
import { readTurnaroundTargets } from "./conversation-state";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { getCharacterTurnaround, adoptCharacterTurnaround } from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import { useRefreshDefinitions } from "@/components/projects/use-refresh-definitions";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { Button } from "@/components/ui/button";
import { activeTask, taskLabels } from "@/components/generation/contracts";
import { useThreadTaskEnded } from "@/components/generation/thread-receipts";
import { readErrorMessage } from "@/lib/read-error";

class ReceiptMismatch extends Error {}
function receiptMessage(error: unknown) {
  return error instanceof ReceiptMismatch
    ? error.message
    : readErrorMessage(error);
}
function checked(data: API.TurnaroundResult, expected: API.TurnaroundTarget) {
  const p = data.target;
  if (
    !p ||
    !isProjectID(p.entry_id) ||
    !isProjectID(p.version_id) ||
    p.entry_id !== expected.entry_id ||
    p.version_id !== expected.version_id ||
    p.expected_revision !== expected.expected_revision ||
    p.look_id !== expected.look_id
  )
    throw new ReceiptMismatch("角色设定与原单不一致。");
  if (data.status === "adopted" || data.status === "candidate") {
    if (
      !isProjectID(data.operation_id) ||
      !isProjectID(data.output_id) ||
      !isProjectID(data.image?.asset_id) ||
      !Number.isSafeInteger(data.image?.asset_revision) ||
      (data.image?.asset_revision ?? 0) < 1 ||
      (data.status === "adopted" && !isProjectID(data.confirmed_version_id))
    )
      throw new ReceiptMismatch("图片版本尚未核实。");
  }
  return data;
}

export function TurnaroundResults({
  manifest,
  params,
  ...props
}: {
  manifest: unknown;
  params: API.getCharacterTurnaroundParams;
  owner: string;
  shownOrders?: readonly string[];
  writable: boolean;
}) {
  const targets = readTurnaroundTargets(manifest);
  if (!targets)
    return <Typeset role="alert">原单角色清单不完整，请重新核对。</Typeset>;
  const batch = targets.length > 1;
  return targets.map((target, i) => (
    <TurnaroundCandidate
      {...props}
      key={params.rid + "-" + target.entry_id}
      params={batch ? { ...params, entry_id: target.entry_id } : params}
      target={target}
      ordinal={batch ? i + 1 : undefined}
    />
  ));
}

export function TurnaroundCandidate({
  params,
  owner,
  target,
  ordinal,
  expectedOrder,
  shownOrders = [],
  writable,
}: {
  params: API.getCharacterTurnaroundParams;
  owner: string;
  target: API.TurnaroundTarget;
  ordinal?: number;
  expectedOrder?: string;
  shownOrders?: readonly string[];
  writable: boolean;
}) {
  const { data, error, isLoading, mutate } = useSWR(
    [owner, params.pid, "turnaround-result", params.sid, params.rid, target],
    async () => checked(await getCharacterTurnaround(params), target),
    {
      refreshInterval: (d) => (activeTask(d?.status) ? 5000 : 0),
      shouldRetryOnError: false,
    },
  );
  const refresh = useRefreshDefinitions(owner, params.pid);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const pendingOrder =
    !error &&
    activeTask(data?.status) &&
    (!expectedOrder || expectedOrder === data?.operation_id)
      ? data?.operation_id
      : undefined;
  const ended = useThreadTaskEnded(params.pid, pendingOrder);
  // SWR pauses polling in background tabs. Once the task card has received
  // a terminal state, read the role-specific receipt even in a hidden tab.
  useEffect(() => {
    if (ended && pendingOrder) void mutate();
  }, [ended, pendingOrder, mutate]);
  async function confirm() {
    if (
      !writable ||
      sending.current ||
      data?.status !== "candidate" ||
      !data.image ||
      problem ||
      error
    )
      return;
    sending.current = true;
    setBusy(true);
    try {
      const done = checked(
        await adoptCharacterTurnaround(params, data.image),
        target,
      );
      if (
        done.status !== "adopted" ||
        done.operation_id !== data.operation_id ||
        done.output_id !== data.output_id ||
        done.image?.asset_id !== data.image.asset_id ||
        done.image?.asset_revision !== data.image.asset_revision
      )
        throw new ReceiptMismatch("采用回执与原图不一致。");
      await mutate(done, { revalidate: false });
      refresh();
    } catch (e) {
      setProblem(receiptMessage(e));
    } finally {
      setBusy(false);
      sending.current = false;
    }
  }
  async function check() {
    if (busy) return;
    setBusy(true);
    try {
      const latest = await mutate();
      if (latest?.status === "adopted") refresh();
      setProblem("");
    } catch (e) {
      setProblem(receiptMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (isLoading) return <Typeset role="status">正在核对三视图…</Typeset>;
  if (
    expectedOrder &&
    data?.operation_id &&
    expectedOrder !== data.operation_id
  )
    return (
      <Typeset role="alert">三视图与原单顺序不一致，请核对原任务。</Typeset>
    );
  const visible =
    !error && (data?.status === "candidate" || data?.status === "adopted");
  return (
    <section
      aria-label={ordinal ? "第 " + ordinal + " 项三视图" : "角色三视图"}
      className="grid min-w-0 gap-2"
    >
      {ordinal && (
        <Typeset variant="label" className="wrap-anywhere">
          第 {ordinal} 项{data?.character_title && " · " + data.character_title}
        </Typeset>
      )}
      {visible &&
        !shownOrders.includes(data.operation_id ?? "") &&
        data.image?.asset_id && (
          <div className="relative h-48 overflow-hidden rounded-lg bg-muted">
            <ProjectMediaPreview
              id={data.image.asset_id}
              projectID={params.pid}
              kind="image"
              fit="contain"
              large
            />
          </div>
        )}
      {error || problem ? (
        <Typeset variant="body" role="alert" className="text-destructive">
          {problem || receiptMessage(error)}
        </Typeset>
      ) : visible ? (
        <Typeset variant="muted" role="status">
          {data.status === "adopted"
            ? "三视图已写入角色新版本。"
            : "采用后将替换该造型的主图和三视图，并确认新版本。"}
        </Typeset>
      ) : activeTask(data?.status) ? (
        <Typeset variant="muted" role="status">
          {ended ? "正在核对三视图…" : taskLabels[data?.status ?? ""]}
        </Typeset>
      ) : (
        <Typeset variant="muted">
          {data?.status === "not_ordered"
            ? "尚无已确认的三视图订单。"
            : data?.status === "failed" ||
                data?.status === "cancelled" ||
                data?.status === "expired"
              ? "原任务已结束，没有可采用的图片。"
              : "原任务暂未交付可用的三视图。"}
        </Typeset>
      )}
      {writable && visible && !problem && data.status === "candidate" && (
        <Button
          className="justify-self-start"
          disabled={busy}
          size="sm"
          onClick={() => void confirm()}
        >
          采用三视图
        </Button>
      )}
      {(!visible || problem) && (
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          disabled={busy}
          onClick={() => void check()}
        >
          核对原任务
        </Button>
      )}
    </section>
  );
}
