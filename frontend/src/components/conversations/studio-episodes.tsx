"use client";

import { BookOpen, X } from "lucide-react";
import { Fragment, useState } from "react";
import { EpisodeChoice } from "./episode-choice";
import { Button } from "@/components/ui/button";
import { EpisodeRange } from "./episode-range";
import { RadioGroup } from "@/components/ui/radio-group";
import { Typeset } from "@/components/ui/typeset";
import { episodeSubtitle } from "@/lib/script-labels";
import {
  isSameSkillVersion,
  isVersionedSkill,
  selectSkillVersion,
} from "./conversation-state";
import type { ConversationController } from "./use-conversation";

type Episode = { id: string; seq_no: number; title?: string };
export type StudioEpisodes = {
  episodes: readonly Episode[];
  current?: string;
  read: (id: string, excerpt?: string) => void;
  detach?: () => void;
};
export const continuitySkill = "episode-continuity-review";

export function hasReviewSkill(manifest: API.RunSnapshot["manifest"]) {
  return (
    Array.isArray(manifest?.builtin_skills) &&
    manifest.builtin_skills.some(
      (item: unknown) =>
        !!item &&
        typeof item === "object" &&
        "name" in item &&
        item.name === continuitySkill,
    )
  );
}

// Continue from the historical selection, not a model-supplied skill or
// a same-name replacement. Older unpinned requests remain text-only.
export function ReviewNext({
  conversation: c,
  selected,
  manifest,
  continuation,
  gaps,
  restore,
  insert,
}: {
  conversation: ConversationController;
  selected: API.SkillVersion[];
  manifest: API.RunSnapshot["manifest"];
  continuation?: { through: number; text: string };
  restore?: string;
  gaps: { from: number; text: string }[];
  insert: (text: string) => void;
}) {
  const pinned = hasReviewSkill(manifest);
  const skill = selected.find((s) => s.builtin_name === continuitySkill);
  const original =
    skill?.enabled && isVersionedSkill(skill) ? skill : undefined;
  const pins = c.settings?.skills ?? [];
  const active = original && pins.some((p) => isSameSkillVersion(p, original));
  const issue = !pinned
    ? undefined
    : c.skillsLoading
      ? "正在核对上轮技能…"
      : c.skillCatalogError || !original
        ? "上轮技能版本不可用，请重新选择审稿技能。"
        : (restore && pins.length > 1) ||
            (!active && (c.methodFixed || pins.length))
          ? "当前技能不同，请先移除已选技能或另起审稿。"
          : undefined;
  function fill(text: string) {
    if (issue) return;
    if (pinned && original && !active)
      c.changeSettings({
        ...c.settings,
        skills: selectSkillVersion(pins, original),
      });
    insert(text);
  }
  if (restore) {
    return issue ? (
      <Typeset as="span" variant="caption">
        {issue}
      </Typeset>
    ) : (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => fill(restore)}
      >
        带回审稿要求
      </Button>
    );
  }
  return (
    <div className="grid min-w-0 gap-1.5">
      {!!gaps.length && (
        <div
          role="group"
          aria-label="相邻集补审"
          className="grid min-w-0 gap-1"
        >
          <Typeset as="span" variant="caption">
            以下相邻集还缺少同时引用两集原文的判断。
          </Typeset>
          <div className="flex flex-wrap gap-1">
            {gaps.map(({ from, text }) => (
              <Button
                key={from}
                type="button"
                variant="outline"
                size="sm"
                disabled={!!issue}
                onClick={() => fill(text)}
              >
                补审第 {from}–{from + 1} 集
              </Button>
            ))}
          </div>
        </div>
      )}
      {continuation && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-fit"
          disabled={!!issue}
          onClick={() => fill(continuation.text)}
        >
          从第 {continuation.through} 集续审
        </Button>
      )}
      <Typeset as="span" variant="caption">
        {issue ??
          (continuation ? "保留一集作衔接。" : "") +
            "先放入草稿，发送后按用量计费。"}
      </Typeset>
    </div>
  );
}

// Match the specialist's range notation. Keep the exact prompt text and
// link only the numbers actually written, never manufacture intervening tags.
const episodePattern =
  /第\s*\d{1,4}(?:\s*(?:集\s*)?[、，,和与至到–—~～-]\s*第?\s*\d{1,4})*\s*集|\bep(?:isodes?)?\.?\s*\d{1,4}(?:\s*(?:to|[–—~-])\s*(?:ep(?:isode)?\.?\s*)?\d{1,4})?(?!\w)/giu;
function episodeMentions(text: string) {
  return Array.from(text.matchAll(episodePattern)).flatMap((match) => {
    const values = Array.from(match[0].matchAll(/\d+/gu));
    if (values.length === 1)
      return [
        { index: match.index, text: match[0], number: Number(values[0]![0]) },
      ];
    return values.map((item) => ({
      index: match.index + item.index,
      text: item[0],
      number: Number(item[0]),
    }));
  });
}

export function linkedEpisodeID(
  text: string,
  episodes: readonly Episode[],
  fallback?: string,
) {
  // The run contract has one optional episode pin. A range stays in the
  // author's question so the review specialist can read both sides.
  if (/(?:全剧|整部剧|跨集|每一集|各集|全部分集)/u.test(text)) return;
  const numbers = new Set(episodeMentions(text).map((m) => m.number));
  if (numbers.size > 1) return;
  return episodes.find((e) =>
    numbers.size ? numbers.has(e.seq_no) : e.id === fallback,
  )?.id;
}

export function episodeTextOptions(
  { episodes, current }: StudioEpisodes,
  query: string,
  all = false,
) {
  const needle = query.replace(/\s+/gu, "").toLocaleLowerCase();
  const numeric = /^(?:第|ep(?:isode)?)?(\d+)集?$/iu.exec(needle)?.[1];
  const candidates =
    needle || all
      ? episodes
      : [episodes.find((e) => e.id === current) ?? episodes[0]];
  return candidates.flatMap((e) => {
    if (!e) return [];
    const text = `第 ${e.seq_no} 集`;
    const title = episodeSubtitle(e.title ?? "", e.seq_no);
    if (
      numeric
        ? !String(e.seq_no).startsWith(numeric)
        : ![text, title]
            .join("")
            .replace(/\s+/gu, "")
            .toLocaleLowerCase()
            .includes(needle)
    )
      return [];
    return [{ id: e.id, text, hint: e.id === current ? "当前阅读" : title }];
  });
}

// Episode numbers in a question are shortcuts to the current manuscript.
// Historical evidence and its original version are shown separately.
export function EpisodePrompt({
  text,
  script,
}: {
  text: string;
  script: StudioEpisodes;
}) {
  const parts = [];
  let offset = 0;
  for (const match of episodeMentions(text)) {
    const row = script.episodes.find((ep) => ep.seq_no === match.number);
    if (!row) continue;
    parts.push(
      <Fragment key={match.index}>
        {text.slice(offset, match.index)}
        <Button
          type="button"
          variant="link"
          size="sm"
          aria-label={`查看当前剧本第 ${row.seq_no} 集正文`}
          className="inline h-auto rounded-sm px-0 py-0 align-baseline text-inherit underline decoration-muted-foreground/60 underline-offset-4"
          onClick={() => script.read(row.id)}
        >
          {match.text}
        </Button>
      </Fragment>,
    );
    offset = match.index + match.text.length;
  }
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
}

export function DraftEpisode({
  id,
  script,
}: {
  id: string;
  script: StudioEpisodes;
}) {
  const ep = script.episodes.find((e) => e.id === id);
  if (!ep) return null;
  return (
    <div className="mx-1.5 mb-1 flex items-center gap-0.5">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={`查看本次引用的第 ${ep.seq_no} 集正文`}
        onClick={() => script.read(ep.id)}
      >
        <BookOpen data-icon="inline-start" />
        引用第 {ep.seq_no} 集
      </Button>
      {script.detach && (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="解除本次分集关联"
          onClick={script.detach}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

const reviewTopics = {
  综合: "核对人物状态、道具归属与实际操作者、时间线",
  人物关系: "核对人物出场、称呼、关系变化，区分出场和仅被提及",
  道具交接: "核对道具交接，分别指出所有者、持有者和实际操作人，区分通话两端",
  时间线: "核对事件先后、时间跳转和人物所处地点，区分现实与闪回",
};
type Topic = keyof typeof reviewTopics;
export function ReviewScope({
  script: { episodes, current },
  apply,
}: {
  script: StudioEpisodes;
  apply: (text: string) => void;
}) {
  const [topic, selectTopic] = useState<Topic>("综合");
  const first = Math.max(
    0,
    Math.min(
      episodes.findIndex((e) => e.id === current),
      episodes.length - 2,
    ),
  );
  const [start, setStart] = useState(episodes[first]?.seq_no);
  const [end, setEnd] = useState(episodes[first + 1]?.seq_no);
  if (!start || !end || episodes.length < 2) return null;
  const count = episodes.filter(
    (episode) => episode.seq_no >= start && episode.seq_no <= end,
  ).length;
  const valid =
    start < end &&
    [start, end].every((n) => episodes.some((e) => e.seq_no === n));
  return (
    <div
      role="group"
      aria-label="跨集审稿范围"
      className="mx-auto grid w-full max-w-md min-w-0 gap-3 px-3 py-2"
    >
      <Typeset as="h3" className="text-base font-semibold">
        核对哪几集？
      </Typeset>
      <EpisodeRange
        label="审稿"
        numbers={episodes.map((e) => e.seq_no)}
        start={start}
        end={end}
        update={(a, b) => {
          setStart(a);
          setEnd(b);
        }}
      />
      <RadioGroup
        aria-label="核对重点"
        className="grid min-w-0 gap-2"
        value={topic}
        onValueChange={(value) => {
          if (Object.hasOwn(reviewTopics, value)) selectTopic(value as Topic);
        }}
      >
        {Object.entries(reviewTopics).map(([label, description]) => (
          <EpisodeChoice
            key={label}
            value={label}
            title={label}
            description={description}
          />
        ))}
      </RadioGroup>
      <Typeset
        variant="muted"
        className="text-sm leading-6 wrap-anywhere"
        aria-live="polite"
      >
        {valid
          ? "已选 " + count + " 集。范围较长时会分轮查阅，可从已读处续审。"
          : "请重新选择有效的起止集。"}
      </Typeset>
      <Button
        type="button"
        className="w-fit pointer-coarse:min-h-11"
        size="sm"
        disabled={!valid}
        onClick={() =>
          apply(
            `请按顺序通读第 ${start} 集至第 ${end} 集，${reviewTopics[topic]}。每项判断引用不同分集的原文，说明实际查阅范围和缺少的依据。只读，不修改项目，不生成媒体。`,
          )
        }
      >
        带入提示词
      </Button>
    </div>
  );
}
