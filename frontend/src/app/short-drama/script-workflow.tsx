"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { inspectBook, readBook } from "./script-analysis";
import { assetNameKey, layoutLine } from "./script-assets";
import { episodeSubtitle } from "@/lib/script-labels";
import { ReferencePassage, ReferenceEpisode } from "./script-reference";
import { ScriptReading } from "./script-reading";
import { ScriptTabs } from "./script-tabs";
import { ScriptEpisodeReader } from "./script-episode-reader";
import type { ComponentProps } from "react";

type Props = ComponentProps<typeof ScriptEpisodeReader> & {
  initialID?: string;
  onSceneCounts?: (counts: Map<string, number>) => void;
  onRead?: (id: string) => void;
  proceed?: (ep: API.Episode, mode: "agent" | "board") => void;
};
export function ScriptWorkflow({
  proceed,
  initialID,
  onSceneCounts,
  navigation = 0,
  onRead,
  ...props
}: Props) {
  const { episodes, projectID, version, owner } = props;
  const anchor = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState(0);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [all, toggle] = useState(true);
  const initial = episodes.findIndex((e) => e.id === initialID);
  const [section, setSection] = useState("剧本正文");
  const [index, select] = useState(Math.max(initial, 0));
  const [lastNavigation, setLastNavigation] = useState(navigation);
  if (navigation !== lastNavigation) {
    setLastNavigation(navigation);
    if (initial >= 0) {
      select(initial);
      toggle(true);
      setSection("剧本正文");
    }
  }
  const end = episodes.at(-1)?.span_end;
  const book = useSWR(
    end
      ? [owner, projectID, version, episodes[0]?.split_set_id, end, "workflow"]
      : null,
    async () => {
      const chars = await readBook(
        projectID,
        version,
        end!,
        new AbortController().signal,
        () => {},
      );
      return inspectBook(episodes, chars);
    },
    { revalidateOnFocus: false },
  );
  useEffect(() => {
    if (!onSceneCounts || !book.data) return;
    const counts = new Map<string, number>();
    for (const { row, scenes } of book.data) {
      if (row.id && scenes.length) counts.set(row.id, scenes.length);
    }
    onSceneCounts(counts);
  }, [book.data, onSceneCounts]);
  const row = book.data?.[index];
  function open(i: number) {
    toggle(false);
    select(i);
    onRead?.(episodes[i]!.id);
    anchor.current?.scrollIntoView({ block: "start" });
    setSection("剧本正文");
  }
  const groups = useMemo(() => {
    type Occurrence = { name: string; hits: number[]; voiceOnly: boolean };
    const result = {
      character: new Map<string, Occurrence>(),
      location: new Map<string, Occurrence>(),
      prop: new Map<string, Occurrence>(),
    };
    book.data?.forEach((episode, i) =>
      episode.assets.forEach(({ kind, name, voiceOnly }) => {
        const group = result[kind];
        const key = assetNameKey(name);
        const item: Occurrence = group.get(key) ?? {
          name,
          hits: [],
          voiceOnly,
        };
        item.hits.push(i);
        item.voiceOnly &&= voiceOnly;
        group.set(key, item);
      }),
    );
    return result;
  }, [book.data]);
  return (
    <Tabs
      ref={anchor}
      value={section}
      onValueChange={(v) => {
        setSection(v);
        if (v === "剧本正文" && episodes[index]) onRead?.(episodes[index].id);
        if (v === "分集大纲") setRange(Math.floor(index / 10));
      }}
      className="min-w-0"
    >
      <ScriptTabs />
      {book.error ? (
        <div role="alert">
          无法读取分集{" "}
          <Button variant="ghost" onClick={() => void book.mutate()}>
            重试
          </Button>
        </div>
      ) : !book.data ? (
        <Typeset role="status">正在读取分集…</Typeset>
      ) : (
        <>
          <TabsContent value="故事设定" className="space-y-6">
            <section className="space-y-2">
              <Typeset as="h3" className="text-base font-semibold">
                故事概览
              </Typeset>
              <Typeset variant="muted">
                全剧 {episodes.length} 集 ·{" "}
                {book.data.reduce((n, e) => n + e.scenes.length, 0)} 个场标
              </Typeset>
              <Typeset variant="caption" className="mt-4">
                开篇原文
              </Typeset>
              <Typeset className="line-clamp-4 text-section leading-7">
                {book.data[0]?.lines
                  .map(layoutLine)
                  .find(
                    (l, j) => l && j > 0 && !book.data![0]!.scenes.includes(j),
                  )}
              </Typeset>
            </section>
            {(["character", "location", "prop"] as const).map((k, i) => {
              const entries = [...groups[k].values()].sort(
                (a, b) => b.hits.length - a.hits.length,
              );
              const more = expanded.includes(k);
              return (
                <section className="border-t pt-5" key={k}>
                  <header className="mb-2 flex items-center justify-between">
                    <Typeset as="h3" className="font-semibold">
                      {["人物", "场景", "道具"][i]}候选{" "}
                      <Typeset
                        as="span"
                        variant="caption"
                        className="ml-1 font-normal"
                      >
                        {entries.length}
                      </Typeset>
                    </Typeset>
                    {entries.length > 5 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={more}
                        onClick={() =>
                          setExpanded((prev) =>
                            more ? prev.filter((x) => x !== k) : [...prev, k],
                          )
                        }
                      >
                        {more ? "收起" : "查看全部"}
                      </Button>
                    )}
                  </header>
                  {entries
                    .slice(0, more ? undefined : 5)
                    .map(({ name, hits, voiceOnly }) => (
                      <Button
                        variant="ghost"
                        key={name}
                        className="flex h-auto min-h-9 w-full justify-start gap-3 px-1 py-1 text-left font-normal whitespace-normal pointer-coarse:min-h-11"
                        title="查看首次标注的分集"
                        onClick={() => open(hits[0]!)}
                      >
                        <Typeset as="span" className="min-w-0 wrap-anywhere">
                          {name}
                          {voiceOnly && "（画外音）"}
                        </Typeset>
                        <Typeset
                          as="span"
                          variant="caption"
                          className="ml-auto shrink-0"
                        >
                          第 {hits[0]! + 1} 集起 · 共 {hits.length} 集
                        </Typeset>
                        <ChevronRight className="text-muted-foreground" />
                      </Button>
                    ))}
                  {!entries.length && (
                    <Typeset variant="muted">原文暂无明确标注</Typeset>
                  )}
                </section>
              );
            })}
          </TabsContent>
          <TabsContent value="分集大纲">
            <div className="mb-4 flex items-center justify-between gap-2">
              <Typeset as="span" variant="muted">
                原文摘录 · 共 {episodes.length} 集
              </Typeset>
              <Picker episodes={episodes} index={index} open={open} />
            </div>
            {episodes.length > 10 && (
              <nav aria-label="分集范围" className="mb-3 flex flex-wrap gap-1">
                {Array.from(
                  { length: Math.ceil(episodes.length / 10) },
                  (_, n) => (
                    <Button
                      key={n}
                      size="sm"
                      variant={range === n ? "secondary" : "ghost"}
                      aria-pressed={range === n}
                      onClick={() => setRange(n)}
                    >
                      {n * 10 + 1}–{Math.min(n * 10 + 10, episodes.length)}
                    </Button>
                  ),
                )}
              </nav>
            )}
            <ol className="divide-y">
              {book.data
                .slice(range * 10, range * 10 + 10)
                .map(({ row: e, lines, scenes, assets }, offset) => {
                  const i = range * 10 + offset;
                  const title = layoutLine(e.title ?? "");
                  const excerpt = lines
                    .map(layoutLine)
                    .filter((l, j) => l && l !== title && !scenes.includes(j))
                    .slice(0, 3)
                    .join(" ");
                  return (
                    <li key={e.id}>
                      <Button
                        variant="ghost"
                        className="block h-auto w-full cursor-pointer rounded-lg px-2 py-4 text-left whitespace-normal hover:bg-muted"
                        onClick={() => open(i)}
                      >
                        <span className="flex items-center gap-3">
                          <Typeset
                            as="strong"
                            className="shrink-0 text-section"
                          >
                            第 {e.seq_no ?? i + 1} 集
                          </Typeset>
                          <Typeset
                            as="span"
                            variant="body"
                            className="min-w-0 wrap-anywhere"
                          >
                            {episodeSubtitle(title, e.seq_no ?? i + 1)}
                          </Typeset>
                          <Typeset
                            as="span"
                            variant="caption"
                            className="ml-auto shrink-0"
                          >
                            {scenes.length} 场标 ·{" "}
                            {
                              assets.filter((a) => a.kind === "character")
                                .length
                            }{" "}
                            人物候选
                          </Typeset>
                        </span>
                        <Typeset
                          as="span"
                          className="mt-2 line-clamp-2 text-(length:--ui-text-prompt) leading-6 text-muted-foreground"
                        >
                          {excerpt || title}
                        </Typeset>
                      </Button>
                    </li>
                  );
                })}
            </ol>
          </TabsContent>
          <TabsContent value="剧本正文">
            {props.onReference && (
              <ReferencePassage
                root={anchor}
                episodes={episodes}
                append={props.onReference}
              />
            )}
            {!all && (
              <div className="mb-5 flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1">
                  <Button
                    aria-label="上一集"
                    size="icon-sm"
                    variant="ghost"
                    disabled={index === 0}
                    onClick={() => open(index - 1)}
                  >
                    <ChevronLeft />
                  </Button>
                  <Picker episodes={episodes} index={index} open={open} />
                  <Button
                    aria-label="下一集"
                    size="icon-sm"
                    variant="ghost"
                    disabled={index + 1 >= episodes.length}
                    onClick={() => open(index + 1)}
                  >
                    <ChevronRight />
                  </Button>
                </div>
                <Button size="sm" variant="ghost" onClick={() => toggle(!all)}>
                  {all ? "单集阅读" : "连续阅读"}
                </Button>
                {props.onReference && row?.row.seq_no && (
                  <ReferenceEpisode
                    number={row.row.seq_no}
                    append={props.onReference}
                  />
                )}
                {!all && props.lockedIDs?.includes(episodes[index]!.id) && (
                  <Typeset as="span" variant="caption">
                    资产已拆解，本集已锁定
                  </Typeset>
                )}
                {!all && props.onReview && row && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={(event) => {
                      const trigger = event.currentTarget;
                      props.onReview?.(episodes[index]!.id, () => {
                        if (!trigger.isConnected) return false;
                        trigger.focus({ preventScroll: true });
                        return true;
                      });
                    }}
                  >
                    出场核对
                  </Button>
                )}
                {!all && proceed && row && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => proceed(row.row, "agent")}
                    >
                      精读本集
                    </Button>
                    <Button size="sm" onClick={() => proceed(row.row, "board")}>
                      进入本集制作
                    </Button>
                  </>
                )}
              </div>
            )}
            {all ? (
              <ScriptEpisodeReader
                {...props}
                book={book.data}
                startAt={index}
                navigation={navigation}
                onSelect={(i) => {
                  select(i);
                  onRead?.(episodes[i]!.id);
                }}
                onSingle={open}
                onProceed={proceed}
              />
            ) : row && row.lines.some((line) => /^#{1,6}\s/.test(line)) ? (
              <div data-reader-body={row.row.id}>
                <ScriptReading text={row.lines.join("\n")} />
              </div>
            ) : (
              row && (
                <article
                  data-reader-body={row.row.id}
                  className="space-y-3 text-section leading-7 wrap-anywhere select-text"
                >
                  {row.lines.map((line, j) =>
                    !line.trim() ? null : row.scenes.includes(j) || j === 0 ? (
                      <Typeset
                        as="h3"
                        className={
                          j === 0
                            ? "mt-6 text-xl font-semibold"
                            : "mt-8 mb-4 border-t pt-5 text-base font-semibold"
                        }
                        key={j}
                      >
                        {row.scenes.includes(j) && (
                          <Typeset
                            as="span"
                            variant="caption"
                            className="mb-1 block font-normal"
                          >
                            第 {row.scenes.indexOf(j) + 1} 场
                          </Typeset>
                        )}
                        {layoutLine(line)}
                      </Typeset>
                    ) : (
                      <Typeset
                        className={
                          /^\*\*.+\*\*$/.test(line.trim())
                            ? "mt-5 mb-0 font-semibold"
                            : "text-foreground/85"
                        }
                        key={j}
                      >
                        {layoutLine(line)}
                      </Typeset>
                    ),
                  )}
                </article>
              )
            )}
          </TabsContent>
        </>
      )}
    </Tabs>
  );
}
function Picker({
  episodes,
  index,
  open,
}: {
  episodes: Props["episodes"];
  index: number;
  open: (i: number) => void;
}) {
  return (
    <NativeSelect
      aria-label="跳转分集"
      size="default"
      value={index}
      onChange={(e) => open(Number(e.target.value))}
    >
      {episodes.map((e, i) => (
        <NativeSelectOption key={e.id} value={i}>
          第 {e.seq_no ?? i + 1} 集
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
