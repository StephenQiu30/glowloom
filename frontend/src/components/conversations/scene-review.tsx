"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR from "swr";
import {
  getScriptOccurrenceSheet,
  decideScriptOccurrences,
} from "@/api/scriptOccurrence";
import { getScriptEpisodeSourceText } from "@/api/script";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Textarea } from "@/components/ui/textarea";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  choices,
  labelOf,
  lineTypes,
  place,
  failures,
  relations,
  narratives,
  hasObject,
  subjectOptions,
  proofText,
  factLabel,
  recordFact,
  characterRelations,
  sameRelation,
} from "./scene-review-state";
import { useSceneReviewWrite } from "./use-scene-review-write";

type Props = {
  pid: string;
  position: API.ScenePosition;
  writable: boolean;
  back: () => void;
};
export function SceneReview({ pid, position, writable, back }: Props) {
  const { structure_id: structure, scene_key: scene } = position;
  const { data, error } = useSWR(
    structure && scene ? ["scene-sheet", pid, structure, scene] : null,
    () =>
      getScriptOccurrenceSheet({ pid, structure: structure!, scene: scene! }),
    { shouldRetryOnError: false },
  );
  return (
    <section className="grid min-w-0 gap-3">
      <Button
        variant="ghost"
        size="sm"
        className="justify-self-start"
        onClick={back}
      >
        返回出场列表
      </Button>
      {error ? (
        <Typeset role="alert">{readErrorMessage(error)}</Typeset>
      ) : data ? (
        <ReviewBody
          key={data.revision}
          writable={writable}
          pid={pid}
          sheet={data}
          done={back}
        />
      ) : (
        <Typeset role="status">正在读取本场…</Typeset>
      )}
    </section>
  );
}

function RawLine({ line, episode }: { line: API.SceneLine; episode?: string }) {
  const start = line.source_start ?? 0,
    end = line.source_end ?? 0;
  const [from, setFrom] = useState(start);
  const to = Math.min(from + 65536, end);
  const { data, error } = useSWR(
    episode && to > from ? ["scene-source", episode, from, to] : null,
    () => getScriptEpisodeSourceText({ eid: episode!, from, to }),
    { shouldRetryOnError: false },
  );
  if (error) return <Typeset role="alert">{readErrorMessage(error)}</Typeset>;
  return (
    <div className="text-xs wrap-anywhere text-muted-foreground">
      {end > start ? (
        <>
          <Typeset as="span">
            原文 {from}–{to}　
          </Typeset>
          {data?.text}
          {from > start && (
            <Button
              variant="link"
              size="sm"
              onClick={() => setFrom(Math.max(start, from - 65536))}
            >
              上一段
            </Button>
          )}
          {to < end && (
            <Button variant="link" size="sm" onClick={() => setFrom(to)}>
              下一段
            </Button>
          )}
        </>
      ) : (
        "此场没有独立场头"
      )}
    </div>
  );
}

function FactPicker({
  line,
  subjects,
  hits,
  save,
  cancel,
}: {
  line: API.SceneLine;
  subjects: API.SceneSubject[];
  hits: API.SceneMatch[];
  save: (item: API.OccurrenceDecision) => void;
  cancel: () => void;
}) {
  const [identity, setIdentity] = useState(line.bound_id ?? "");
  const [relation, setRelation] = useState(
    line.type === "heading" || line.type === "action" ? "visible" : "voice",
  );
  const [object, setObject] = useState("");
  const [narrative, setNarrative] = useState("present");
  const [polarity, setPolarity] = useState("positive");
  const [field, setField] = useState("text");
  const value = (field === "speaker" ? line.speaker : line.text) ?? "";
  const [range, setRange] = useState<[number, number] | null>(null);
  const quote = range
    ? proofText(
        line,
        field,
        Array.from(value.slice(0, range[0])).length,
        value.slice(...range),
      )
    : proofText(line, field, 0, value);
  const target = subjects.find((s) => s.id === identity);
  const kinds = choices(relations).filter(
    ({ value }) =>
      target?.kind === "character" || ["visible", "mentioned"].includes(value),
  );
  function choose(id: string) {
    setIdentity(id);
    setObject("");
    if (
      subjects.find((s) => s.id === id)?.kind !== "character" &&
      relation !== "mentioned"
    )
      setRelation("visible");
  }
  function commit(rejected: boolean) {
    if (!quote || !target) return;
    save({
      kind: target.kind,
      subject_id: target.id,
      relation,
      narrative,
      polarity,
      rejected,
      object_id: hasObject(relation) ? object : undefined,
      quotes: [quote],
    });
  }
  const disabled = !target || !quote || (hasObject(relation) && !object);
  const objects = subjects.filter(
    (s) =>
      s.id !== identity &&
      (relation === "learns" ||
        s.kind ===
          (Object.hasOwn(characterRelations, relation) ? "character" : "prop")),
  );
  const candidates = subjectOptions(subjects).filter((s) =>
    hits.some((h) => h.candidates?.includes(s.value)),
  );
  return (
    <div className="grid min-w-0 gap-2 rounded-lg bg-muted/60 p-3">
      {candidates.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {candidates.map((v) => (
            <Button
              key={v.value}
              type="button"
              size="sm"
              variant={v.value === identity ? "secondary" : "outline"}
              className="max-w-full"
              onClick={() => choose(v.value)}
            >
              <Typeset as="span" className="truncate">
                {v.label}
              </Typeset>
            </Button>
          ))}
        </div>
      )}
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <OptionSelect
          label="核对主体"
          placeholder="选择主体"
          className="w-full"
          value={identity}
          options={subjectOptions(subjects)}
          onValueChange={choose}
        />
        <OptionSelect
          label="主体关系"
          value={relation}
          options={kinds}
          onValueChange={(v) => {
            setRelation(v);
            setObject("");
          }}
        />
        {hasObject(relation) && (
          <OptionSelect
            label="关系对象"
            placeholder="选择对象"
            value={object}
            options={subjectOptions(objects)}
            onValueChange={setObject}
          />
        )}
        <OptionSelect
          label="叙事范围"
          value={narrative}
          options={choices(narratives)}
          onValueChange={setNarrative}
        />
        <OptionSelect
          label="肯定或否定"
          value={polarity}
          options={choices({ positive: "肯定", negative: "否定" })}
          onValueChange={setPolarity}
        />
        {line.speaker && (
          <OptionSelect
            label="引文来源"
            value={field}
            options={choices({ text: "正文", speaker: "说话人" })}
            onValueChange={(v) => {
              setField(v);
              setRange(null);
            }}
          />
        )}
      </div>
      <Textarea
        aria-label="选取引文"
        readOnly
        value={value}
        className="max-h-32 min-h-14"
        onSelect={(event) => {
          const { selectionStart: start, selectionEnd: end } =
            event.currentTarget;
          setRange(end > start ? [start, end] : null);
        }}
      />
      <Typeset variant="caption" className="wrap-anywhere">
        {quote ? "依据「" + quote.text + "」" : "请在正文中选取 1–360 个字"}
      </Typeset>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={cancel}>
          取消
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => commit(true)}
        >
          拒绝候选
        </Button>
        <Button size="sm" disabled={disabled} onClick={() => commit(false)}>
          加入判断
        </Button>
      </div>
    </div>
  );
}

function ReviewBody({
  pid,
  sheet,
  writable,
  done,
}: {
  pid: string;
  sheet: API.ReviewSheet;
  writable: boolean;
  done: () => void;
}) {
  const pos = sheet.position,
    lines = sheet.lines ?? [],
    subjects = sheet.subjects ?? [];
  const [editing, setEditing] = useState<string>();
  const [original, setOriginal] = useState<string>();
  const [facts, setFacts] = useState(sheet.decision?.facts ?? []);
  const [checked, setChecked] = useState(sheet.decision?.reviewed ?? []);
  const [empty, setEmpty] = useState(!!sheet.decision?.empty_scene);
  const [issue, setIssue] = useState(sheet.decision?.reason ?? "");
  const submit = useSceneReviewWrite(done);
  const noAccepted = !facts.some((f) => !f.rejected);
  const canComplete =
    lines.length > 0 &&
    lines.every((l) => !!l.key && checked.includes(l.key)) &&
    (!noAccepted || empty) &&
    !issue;
  function send(verified: boolean) {
    const body: API.ReviewCommand = {
      request_key: crypto.randomUUID(),
      structure_id: pos?.structure_id,
      scene_key: pos?.scene_key,
      expected_revision: sheet.revision,
      decision: {
        status: verified ? "verified" : issue ? "failed" : "pending",
        reason: issue,
        empty_scene: verified && noAccepted && empty,
        facts,
        reviewed: checked,
      },
    };
    void submit.write(() => decideScriptOccurrences({ pid }, body));
  }
  return (
    <>
      <Typeset as="h3" variant="label" className="wrap-anywhere">
        {place(pos)}
      </Typeset>
      {pos?.reason === "context_changed" && (
        <Typeset variant="muted" role="status">
          原文或主体已变更，请重新核对本场。
        </Typeset>
      )}
      {!subjects.length && (
        <Typeset variant="muted">
          先在资产库确认人物、场景或道具，再补录关系。
        </Typeset>
      )}
      <div className="min-w-0 divide-y">
        {lines.map((line, i) => {
          const key = line.key!,
            hasFact = facts.some((f) =>
              f.quotes?.some((q) => q.line_key === key),
            );
          const hits = (sheet.matches ?? []).filter(
            (m) => m.quote?.line_key === key,
          );
          return (
            <div key={key} className="grid min-w-0 gap-2 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {writable && (
                  <Checkbox
                    aria-label={"核对第" + (i + 1) + "行"}
                    checked={checked.includes(key)}
                    disabled={hasFact || submit.locked}
                    onCheckedChange={(v) =>
                      setChecked(
                        v === true
                          ? [...checked, key]
                          : checked.filter((x) => x !== key),
                      )
                    }
                  />
                )}
                {labelOf(lineTypes, line.type)} {line.speaker}
                {hits.some((h) => (h.candidates?.length ?? 0) > 1) && (
                  <Typeset as="span">同名待辨</Typeset>
                )}
                <Button
                  variant="link"
                  size="sm"
                  className="ml-auto px-1"
                  onClick={() =>
                    setOriginal(original === key ? undefined : key)
                  }
                >
                  {original === key ? "收起" : "查看原文"}
                </Button>
                {writable &&
                  subjects.length > 0 &&
                  (line.text || line.speaker) && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={submit.locked}
                      onClick={() => setEditing(key)}
                    >
                      补录关系
                    </Button>
                  )}
              </div>
              <Typeset variant="body" className="wrap-anywhere">
                {line.text || "无独立场头"}
              </Typeset>
              {sheet.suggestions
                ?.filter(
                  (f) =>
                    f.quotes?.[0]?.line_key === key &&
                    !facts.some((saved) => sameRelation(saved, f)),
                )
                .map((f, index) => (
                  <div
                    key={index}
                    className="flex flex-wrap items-center gap-2 text-xs"
                  >
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      待核对 · {factLabel(f, subjects)}
                      {f.quotes?.slice(1).map((q) => (
                        <Typeset
                          as="span"
                          key={q.line_key}
                          className="block text-muted-foreground"
                        >
                          指代依据 · {q.text}
                        </Typeset>
                      ))}
                    </span>
                    {writable &&
                      [false, true].map((rejected) => (
                        <Button
                          key={String(rejected)}
                          size="sm"
                          variant={rejected ? "ghost" : "outline"}
                          disabled={submit.locked}
                          onClick={() => {
                            setFacts(recordFact(facts, { ...f, rejected }));
                            setChecked([
                              ...new Set([
                                ...checked,
                                key,
                                ...(f.quotes ?? []).flatMap((q) =>
                                  q.line_key ? [q.line_key] : [],
                                ),
                              ]),
                            ]);
                            if (!rejected) setEmpty(false);
                          }}
                        >
                          {rejected ? "排除" : "采纳"}
                        </Button>
                      ))}
                  </div>
                ))}
              {original === key && (
                <RawLine line={line} episode={pos?.episode_id} />
              )}
              {editing === key && writable && (
                <FactPicker
                  line={line}
                  subjects={subjects}
                  hits={hits}
                  cancel={() => setEditing(undefined)}
                  save={(fact) => {
                    setFacts(recordFact(facts, fact));
                    if (!checked.includes(key)) setChecked([...checked, key]);
                    setEmpty(false);
                    setEditing(undefined);
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {facts.map((f, i) => (
        <div
          key={i}
          className="flex items-center gap-2 rounded-md bg-muted/40 p-2 text-sm"
        >
          <div className="min-w-0 flex-1 wrap-anywhere">
            {factLabel(f, subjects)}
            <Typeset variant="caption">
              {f.quotes?.map((q) => q.text).join("　")}
            </Typeset>
          </div>
          {writable && (
            <Button
              size="sm"
              variant="ghost"
              disabled={submit.locked}
              onClick={() => {
                setFacts(facts.filter((_, j) => j !== i));
                setEmpty(false);
              }}
            >
              移除
            </Button>
          )}
        </div>
      ))}
      {writable && (
        <>
          {noAccepted && (
            <Label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={empty}
                disabled={submit.locked}
                onCheckedChange={(v) => setEmpty(v === true)}
              />
              确认本场没有需登记的关系
            </Label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <OptionSelect
              value={issue}
              label="核对缺口"
              options={choices({ "": "无待补资料", ...failures })}
              size="sm"
              onValueChange={setIssue}
              disabled={submit.locked}
            />
            <Typeset as="span" variant="caption" className="ml-auto">
              已核 {checked.length}/{lines.length} 行
            </Typeset>
          </div>
          {submit.failure && <FeedbackToast message={submit.failure} />}
          <div className="flex flex-wrap justify-end gap-2">
            {submit.retry ? (
              <Button
                size="sm"
                disabled={submit.pending}
                onClick={submit.retry}
              >
                重试原请求
              </Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={submit.locked || !!editing}
                  onClick={() => send(false)}
                >
                  保存进度
                </Button>
                <Button
                  size="sm"
                  disabled={submit.locked || !!editing || !canComplete}
                  onClick={() => send(true)}
                >
                  完成核对
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
