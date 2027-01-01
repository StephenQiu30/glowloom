"use client";

import { BookOpen, X } from "lucide-react";
import { Fragment, useState } from "react";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Typeset } from "@/components/ui/typeset";
import { episodeSubtitle } from "@/lib/script-labels";

type Episode = { id: string; seq_no: number; title?: string };
export type StudioEpisodes = {
  episodes: readonly Episode[];
  current?: string;
  read: (id: string) => void;
  detach?: () => void;
};
export const continuitySkill = "episode-continuity-review";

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
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <NativeSelect
          size="sm"
          aria-label="审稿起始集"
          value={start}
          onChange={(event) => {
            const seq = Number(event.currentTarget.value);
            setStart(seq);
            const next = episodes.find((e) => e.seq_no > seq);
            if (end <= seq && next) setEnd(next.seq_no);
          }}
        >
          {episodes.slice(0, -1).map((e) => (
            <NativeSelectOption key={e.id} value={e.seq_no}>
              第 {e.seq_no} 集
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Typeset as="span" variant="caption">
          至
        </Typeset>
        <NativeSelect
          size="sm"
          aria-label="审稿结束集"
          value={end}
          onChange={(event) => setEnd(Number(event.currentTarget.value))}
        >
          {episodes
            .filter((e) => e.seq_no > start)
            .map((e) => (
              <NativeSelectOption key={e.id} value={e.seq_no}>
                第 {e.seq_no} 集
              </NativeSelectOption>
            ))}
        </NativeSelect>
      </div>
      <RadioGroup
        aria-label="核对重点"
        className="flex min-w-0 flex-wrap gap-1.5"
        value={topic}
        onValueChange={(value) => {
          if (Object.hasOwn(reviewTopics, value)) selectTopic(value as Topic);
        }}
      >
        {Object.keys(reviewTopics).map((label) => (
          <Label
            key={label}
            className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent bg-muted px-2 py-1 text-sm hover:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring has-data-[state=checked]:border-foreground/40 pointer-coarse:min-h-11"
          >
            <RadioGroupItem value={label} className="size-3.5" />
            {label}
          </Label>
        ))}
      </RadioGroup>
      <Typeset
        variant="muted"
        className="text-sm leading-6 wrap-anywhere"
        aria-live="polite"
      >
        {reviewTopics[topic]}。逐项附原文，缺少依据时标明。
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
