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
import { lineTypes, choices, subjectOptions } from "./scene-review-state";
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
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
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
function isSpeech(type: string) {
  return type === "dialogue" || type === "voiceover" || type === "inner";
}

function bindingKey(pin?: API.SpeakerBinding) {
  return pin?.character_id && pin.version_id
    ? pin.character_id + "/" + pin.version_id
    : "";
}

function speakerEdit(original?: API.SpeakerBinding, next?: API.SpeakerBinding) {
  if (bindingKey(original) === bindingKey(next)) return {};
  return next ? { speaker_binding: next } : { clear_speaker: true };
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
  const [bindings, setBindings] = useState(() =>
    lines.map((l) => l.speaker_binding),
  );
  const [onlySpeech, setOnlySpeech] = useState(false);
  const characters = (source.characters ?? []).filter(
    (c) => c.kind === "character" && c.id && c.version_id && c.name,
  );
  const byId = new Map(characters.map((c) => [c.id, c]));
  const options = subjectOptions(characters)
    .map(({ value, label }) => {
      const character = byId.get(value)!;
      const binding = {
        character_id: character.id,
        version_id: character.version_id,
      };
      return { value: bindingKey(binding), label, binding };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  const changed = types.some(
    (v, i) =>
      v !== lines[i].suggested ||
      bindingKey(lines[i].speaker_binding) !== bindingKey(bindings[i]),
  );
  const speech = types.filter(isSpeech).length;
  const bound = bindings.filter((v, i) => v && isSpeech(types[i])).length;
  const conflict = bindings.some((v, i) => v && !isSpeech(types[i]));
  function selectSpeaker(row: number, binding?: API.SpeakerBinding) {
    setBindings((current) => current.map((v, i) => (i === row ? binding : v)));
  }

  function confirm() {
    const body: API.InventoryCommand = {
      episode_id: source.episode_id,
      script_version_id: source.script_version_id,
      script_revision: source.script_revision,
      episode_revision: source.episode_revision,
      structure_version: source.structure_version,
      source_hash: source.source_hash,
      request_key: crypto.randomUUID(),
      choices: lines.map((v, i) => ({
        key: v.key,
        type: types[i],
        ...speakerEdit(v.speaker_binding, bindings[i]),
      })),
      ack_invalidate: ack,
    };
    void submit.write(() => confirmEpisodeLines({ pid }, body));
  }
  return (
    <>
      <Typeset as="h3" variant="label" className="break-words">
        {layoutLine(source.title ?? "") || "本集"} · 分场核对
      </Typeset>
      {(speech > 0 || onlySpeech) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Typeset role="status" variant="muted">
            已绑定 {bound} / {speech} 行台词
          </Typeset>
          <Label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={onlySpeech}
              onCheckedChange={(v) => setOnlySpeech(v === true)}
            />
            只看台词
          </Label>
        </div>
      )}
      {speech > 0 && !characters.length && (
        <Typeset variant="muted">在资产库确认角色后，即可绑定说话人。</Typeset>
      )}
      <div className="max-h-[45dvh] divide-y overflow-auto">
        {lines.map((line, i) => {
          const spoken = isSpeech(types[i]);
          const pin = bindings[i],
            original = line.speaker_binding;
          if (onlySpeech && !spoken && !pin) return null;
          const oldKey = bindingKey(original);
          const historical = oldKey && !options.some((o) => o.value === oldKey);
          const candidate = options.find(
            (o) => o.binding.character_id === line.speaker_candidate_id,
          );
          const cue = "第" + (i + 1) + "行";
          const action = pin
            ? "解除绑定"
            : original
              ? "恢复原绑定"
              : candidate
                ? "绑定 " + byId.get(line.speaker_candidate_id)?.name
                : "";
          return (
            <div
              key={line.key}
              className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-3 py-2"
            >
              <Typeset variant="body" className="min-w-0 wrap-anywhere">
                {line.text}
              </Typeset>
              <OptionSelect
                label={cue + "分类"}
                size="sm"
                value={types[i]}
                onValueChange={(value) =>
                  setTypes(types.map((v, j) => (j === i ? value : v)))
                }
                options={choices(lineTypes)}
                disabled={submit.locked}
              />
              {(spoken || pin) && (options.length > 0 || original) && (
                <div className="col-span-full flex min-w-0 flex-wrap items-center gap-2">
                  <OptionSelect
                    label={cue + "说话人"}
                    className="max-w-full min-w-0"
                    size="sm"
                    options={[
                      { value: "", label: "未绑定说话人" },
                      ...(historical
                        ? [
                            {
                              value: oldKey,
                              label:
                                (byId.get(original?.character_id)?.name ??
                                  line.speaker ??
                                  "原角色") + " · 已固定旧版",
                            },
                          ]
                        : []),
                      ...options,
                    ]}
                    value={bindingKey(pin)}
                    disabled={submit.locked}
                    onValueChange={(key) =>
                      selectSpeaker(
                        i,
                        key === oldKey
                          ? original
                          : options.find((o) => o.value === key)?.binding,
                      )
                    }
                  />
                  {action && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={submit.locked}
                      className="max-w-full"
                      aria-label={cue + action}
                      onClick={() =>
                        selectSpeaker(
                          i,
                          pin ? undefined : (original ?? candidate?.binding),
                        )
                      }
                    >
                      <span className="truncate">{action}</span>
                    </Button>
                  )}
                  {!spoken && pin && (
                    <Typeset variant="caption" role="alert">
                      请先解除说话人绑定，或恢复台词分类。
                    </Typeset>
                  )}
                </div>
              )}
            </div>
          );
        })}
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
                conflict ||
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
