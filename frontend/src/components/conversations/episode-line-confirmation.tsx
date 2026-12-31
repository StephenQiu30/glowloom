"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR from "swr";
import {
  previewEpisodeLines,
  confirmEpisodeLines,
} from "@/api/scriptOccurrence";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { layoutLine } from "@/lib/script-labels";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { lineTypes, choices } from "./scene-review-state";
import { useSceneReviewWrite } from "./use-scene-review-write";

export function EpisodeLineConfirmation({
  pid,
  eid,
  back,
}: {
  pid: string;
  eid: string;
  back: () => void;
}) {
  const { data, error } = useSWR(
    ["episode-inventory", pid, eid],
    () => previewEpisodeLines({ pid, eid }),
    { shouldRetryOnError: false },
  );
  return (
    <div className="grid min-w-0 gap-3">
      <Button
        size="sm"
        variant="ghost"
        onClick={back}
        className="justify-self-start"
      >
        返回分集
      </Button>
      {error ? (
        <Typeset role="alert">{readErrorMessage(error)}</Typeset>
      ) : data?.lines?.length ? (
        <Classify
          key={data.script_revision}
          pid={pid}
          source={data}
          done={back}
        />
      ) : (
        <Typeset role="status">正在读取正文…</Typeset>
      )}
    </div>
  );
}
function Classify({
  pid,
  source,
  done,
}: {
  pid: string;
  source: API.InventoryPreview;
  done: () => void;
}) {
  const lines = source.lines ?? [];
  const [types, setTypes] = useState(() =>
    lines.map((l) => l.suggested ?? "action"),
  );
  const [ack, setAck] = useState(false);
  const submit = useSceneReviewWrite(done);
  const changed = types.some((v, i) => v !== lines[i].suggested);
  function confirm() {
    const body: API.InventoryCommand = {
      episode_id: source.episode_id,
      script_version_id: source.script_version_id,
      script_revision: source.script_revision,
      episode_revision: source.episode_revision,
      structure_version: source.structure_version,
      source_hash: source.source_hash,
      request_key: crypto.randomUUID(),
      choices: lines.map((v, i) => ({ key: v.key, type: types[i] })),
      ack_invalidate: ack,
    };
    void submit.write(() => confirmEpisodeLines({ pid }, body));
  }
  return (
    <>
      <Typeset as="h3" variant="label" className="break-words">
        {layoutLine(source.title ?? "") || "本集"} · 分场核对
      </Typeset>
      <div className="max-h-[45dvh] divide-y overflow-auto">
        {lines.map((line, i) => (
          <div
            key={line.key}
            className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-3 py-2"
          >
            <Typeset variant="body" className="min-w-0 wrap-anywhere">
              {line.text}
            </Typeset>
            <OptionSelect
              label={"第" + (i + 1) + "行分类"}
              size="sm"
              value={types[i]}
              onValueChange={(value) =>
                setTypes(types.map((v, j) => (j === i ? value : v)))
              }
              options={choices(lineTypes)}
              disabled={submit.locked}
            />
          </div>
        ))}
      </div>
      {source.requires_ack && (
        <Label className="flex items-start gap-2 text-sm">
          <Checkbox
            disabled={submit.locked}
            checked={ack}
            onCheckedChange={(v) => setAck(v === true)}
          />
          确认重新分场，已有分镜保留，受影响的场次需复核。
        </Label>
      )}
      {submit.failure && <FeedbackToast message={submit.failure} />}
      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={
            submit.retry
              ? submit.pending
              : submit.locked ||
                (!!source.requires_ack && !ack) ||
                (!!source.structure_version && !changed)
          }
          onClick={submit.retry ?? confirm}
        >
          {submit.retry ? "重试原请求" : "确认分场"}
        </Button>
      </div>
    </>
  );
}
