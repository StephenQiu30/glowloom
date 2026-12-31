"use client";
import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { isShotField, shotFields } from "./shot-fields";
import { useRef, useState } from "react";
import useSWR from "swr";
import { decideAgentShotField, getAgentShotField } from "@/api/agent";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";

export function readShotProposals(snapshot: Pick<API.RunSnapshot, "events">) {
  const payload = snapshot.events?.findLast(
    (e) => e.event_type === "run.completed",
  )?.payload;
  const rows: unknown = payload?.shot_field_proposals;
  const group = rows !== undefined;
  const list = group ? rows : [payload?.shot_field_proposal];
  if (
    !Array.isArray(list) ||
    list.length < (group ? 2 : 1) ||
    list.length > 20 ||
    (group && payload?.shot_field_proposal)
  )
    return null;
  const proposals = list.map((item: unknown) => readProposal(item));
  const first = proposals[0]?.change;
  if (
    !first ||
    proposals.some(
      (p) =>
        !p ||
        p.change.canvas_id !== first.canvas_id ||
        p.change.field !== first.field,
    ) ||
    new Set(proposals.map((p) => p?.id)).size !== list.length ||
    new Set(proposals.map((p) => p?.change.node_id)).size !== list.length ||
    new Set(proposals.map((p) => p?.change.shot_id)).size !== list.length
  )
    return null;
  return proposals.filter((p): p is NonNullable<typeof p> => !!p);
}

export function ShotFieldProposal({
  snapshot,
  projectID,
  writable,
  locate,
}: {
  snapshot: Pick<API.RunSnapshot, "events" | "root_run_id" | "session_id">;
  projectID: string;
  writable: boolean;
  locate?: (id: string) => void;
}) {
  const proposals = readShotProposals(snapshot);
  if (!proposals) return null;
  return proposals.map((proposal, index) => {
    const { change, id } = proposal;
    const params = {
      pid: projectID,
      sid: snapshot.session_id,
      rid: snapshot.root_run_id,
      proposal: id,
    };
    return (
      <Decision
        key={id}
        params={params}
        writable={writable}
        ordinal={proposals.length > 1 ? index + 1 : undefined}
        locate={locate ? () => locate(change.node_id) : undefined}
        label={shotFields[change.field]}
        linked={proposal.linked}
        before={change.before}
        after={change.after}
        href={`/canvas?${new URLSearchParams({ canvas_id: change.canvas_id, node_id: change.node_id })}`}
      />
    );
  });
}

function readProposal(item: unknown) {
  if (
    !item ||
    typeof item !== "object" ||
    !("id" in item) ||
    !isProjectID(item.id) ||
    !("change" in item) ||
    !item.change ||
    typeof item.change !== "object"
  )
    return;
  const c = item.change as Record<string, unknown>;
  const linked = "linked" in item ? item.linked : undefined;
  let linkedID: string | undefined;
  if (linked !== undefined) {
    if (
      !linked ||
      typeof linked !== "object" ||
      !("node_id" in linked) ||
      !isProjectID(linked.node_id) ||
      linked.node_id === c.node_id ||
      !("input_revision" in linked) ||
      typeof linked.input_revision !== "string" ||
      !/^[1-9]\d*$/.test(linked.input_revision) ||
      (c.field !== "image_prompt" && c.field !== "video_prompt")
    )
      return;
    linkedID = linked.node_id;
  }
  if (
    !isProjectID(c.canvas_id) ||
    !isProjectID(c.node_id) ||
    !isProjectID(c.shot_id) ||
    !isShotField(c.field) ||
    typeof c.before !== "string" ||
    !c.before.trim() ||
    typeof c.after !== "string" ||
    !c.after.trim() ||
    c.before.trim() === c.after.trim() ||
    c.after.includes("\0") ||
    /[\r\n]/.test(c.after) ||
    Array.from(c.after).length > 500
  )
    return;
  return {
    id: item.id,
    linked: linkedID
      ? `/canvas?${new URLSearchParams({ canvas_id: c.canvas_id, node_id: linkedID })}`
      : undefined,
    change: {
      canvas_id: c.canvas_id,
      node_id: c.node_id,
      shot_id: c.shot_id,
      field: c.field,
      before: c.before,
      after: c.after,
    },
  };
}

function verify(receipt: API.ShotFieldDecision, id: string) {
  if (
    receipt.proposal_id !== id ||
    !receipt.status ||
    !["pending", "adopted", "discarded"].includes(receipt.status) ||
    (receipt.status === "adopted" &&
      (!/^[1-9]\d*$/.test(receipt.content_revision ?? "") ||
        !/^\d+$/.test(receipt.commit_seq ?? "")))
  )
    throw new Error("镜头决定回执不匹配");
  return receipt;
}

function Decision({
  ordinal,
  params,
  writable,
  label,
  linked,
  before,
  after,
  href,
  locate,
}: {
  ordinal?: number;
  params: API.getAgentShotFieldParams;
  writable: boolean;
  label: string;
  linked?: string;
  before: string;
  after: string;
  href: string;
  locate?: () => void;
}) {
  const state = useSWR(
    ["agent-shot-field", params.pid, params.sid, params.rid, params.proposal],
    async () => verify(await getAgentShotField(params), params.proposal),
    { shouldRetryOnError: false },
  );
  const flight = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function decide(decision: "adopted" | "discarded") {
    if (flight.current || !writable || state.data?.status !== "pending") return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      const result = verify(
        await decideAgentShotField(params, { decision }),
        params.proposal,
      );
      if (result.status !== decision) throw new Error("决定回执不匹配");
      await state.mutate(result, { revalidate: false });
    } catch (cause) {
      const latest = await state.mutate().catch(() => undefined);
      if (latest?.status !== decision)
        setError(
          cause instanceof RequestError && cause.status === 409
            ? "字段或决定已变化。请查看原镜头，再决定是否放弃这项建议。"
            : "决定结果待核对，请读取原回执。",
        );
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      aria-label={
        ordinal ? "选中第 " + ordinal + " 项修改建议" : "单镜修改建议"
      }
      className="my-2 grid min-w-0 gap-2 text-sm wrap-anywhere"
    >
      <Typeset className="font-medium">
        {ordinal && "选中第 " + ordinal + " 项 · "}
        {label}修改建议
      </Typeset>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
        <dt className="text-muted-foreground">原文</dt>
        <dd className="text-muted-foreground">{before}</dd>
        <dt className="text-muted-foreground">建议</dt>
        <dd>{after}</dd>
      </dl>
      {linked && (
        <Link className="text-sm underline" href={linked}>
          {label === "首帧提示词" ? "同步修改首帧草稿" : "同步修改视频草稿"}
        </Link>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {state.data?.status === "pending" && writable && (
          <>
            <Button
              size="sm"
              disabled={busy || !!state.error}
              onClick={() => void decide("adopted")}
            >
              采用修改
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !!state.error}
              onClick={() => void decide("discarded")}
            >
              放弃建议
            </Button>
          </>
        )}
        {state.data?.status === "adopted" && (
          <Typeset
            as="span"
            role="status"
            title={`画布修订 ${state.data.content_revision}`}
          >
            已采用
          </Typeset>
        )}
        {state.data?.status === "discarded" && (
          <Typeset as="span" role="status">
            已放弃
          </Typeset>
        )}
        {locate ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground"
            onClick={locate}
          >
            定位原镜头
          </Button>
        ) : (
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground"
          >
            <Link href={href}>定位原镜头</Link>
          </Button>
        )}
        {state.error || error ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void state
                .mutate()
                .then(() => setError(""))
                .catch(() => setError("无法读取原决定。"))
            }
          >
            读取原回执
          </Button>
        ) : null}
      </div>
      {(error || state.error) && (
        <FeedbackToast
          message={error || "无法读取这项建议的决定。"}
          onDismiss={() => setError("")}
        />
      )}
    </section>
  );
}
