"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { episodeLabel } from "@/lib/script-labels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChevronRight, Ellipsis, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { getScriptVersionSourceText } from "@/api/script";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { RequestError } from "@/lib/request";
import { ScriptReading } from "./script-reading";
import { layoutLine } from "./script-assets";

export type ReviewEpisode = (episodeId: string, restore: () => boolean) => void;

type ConfirmedEpisode = API.Episode & { id: string };
const maxScalarRead = 65_536;

export function ScriptEpisodeReader({
  book,
  startAt = 0,
  onSelect,
  onSingle,
  onReview,
  onProceed,
  lockedIDs = [],
  episodes,
  owner,
  projectID,
  version,
}: {
  book?: { lines: string[] }[];
  startAt?: number;
  onSelect?: (index: number) => void;
  onSingle?: (index: number) => void;
  onReview?: ReviewEpisode;
  onProceed?: (episode: API.Episode, mode: "agent" | "board") => void;
  lockedIDs?: string[];
  episodes: ConfirmedEpisode[];
  owner: string;
  projectID: string;
  version: string;
}) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const start = useRef(startAt);
  const changed = useRef(onSelect);
  useEffect(() => {
    changed.current = onSelect;
  }, [onSelect]);
  useEffect(() => {
    const viewport = root.current?.closest<HTMLElement>("[data-script-scroll]");
    if (!viewport || !book) return;
    const rows = Array.from(
      root.current!.querySelectorAll<HTMLElement>("[data-reader-row]"),
    );
    let active = start.current;
    if (active > 0) rows[active]?.scrollIntoView({ block: "start" });
    let frame = 0;
    function sync() {
      frame = 0;
      const top = viewport!.getBoundingClientRect().top + 48;
      const next = Math.max(
        0,
        rows.findLastIndex((row) => row.getBoundingClientRect().top <= top),
      );
      if (next !== active) {
        active = next;
        changed.current?.(active);
      }
    }
    const scroll = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    viewport.addEventListener("scroll", scroll);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", scroll);
    };
  }, [book]);
  function restoreEpisode(index: number, id: string) {
    const row =
      root.current?.querySelectorAll<HTMLElement>("[data-reader-row]")[index];
    const trigger = row?.querySelector<HTMLButtonElement>(
      "[data-episode-menu]",
    );
    if (row?.dataset.readerRow !== id || !trigger?.isConnected) return false;
    row.scrollIntoView?.({ block: "start" });
    trigger.focus({ preventScroll: true });
    changed.current?.(index);
    return true;
  }
  const anyOpen = episodes.some((e) => !collapsed.includes(e.id));
  return (
    <div
      ref={root}
      className="grid min-w-0 grid-cols-1 gap-5 rounded-xl bg-foreground/[0.04] p-4 sm:p-7"
    >
      <Typeset as="h3">
        <Button
          variant="ghost"
          className="bg-transparent!"
          aria-expanded={anyOpen}
          aria-label={`${anyOpen ? "收起" : "展开"}全部 共 ${episodes.length} 集`}
          onClick={() => setCollapsed(anyOpen ? episodes.map((e) => e.id) : [])}
        >
          <ChevronRight
            data-icon="inline-start"
            className={anyOpen ? "rotate-90" : undefined}
          />
          <Typeset as="span" className="text-lg font-semibold">
            剧本正文
          </Typeset>
        </Button>
      </Typeset>
      {episodes.map((episode, index) => (
        <Collapsible
          data-reader-row={episode.id}
          className="min-w-0 scroll-mt-4"
          key={episode.id}
          open={!collapsed.includes(episode.id)}
          onOpenChange={(open) =>
            setCollapsed((ids) =>
              open
                ? ids.filter((id) => id !== episode.id)
                : [...ids, episode.id],
            )
          }
        >
          <Typeset as="h4" className="flex min-w-0 items-center">
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                className="group h-auto min-h-9 min-w-0 justify-start bg-transparent! py-1 text-left"
              >
                <ChevronRight
                  data-icon="inline-start"
                  className="group-data-[state=open]:rotate-90"
                />
                <Typeset
                  as="span"
                  className="min-w-0 text-base font-medium wrap-anywhere whitespace-normal"
                >
                  {book
                    ? episodeLabel(episode, index)
                    : layoutLine(episode.title ?? "") || `第 ${index + 1} 集`}
                </Typeset>
              </Button>
            </CollapsibleTrigger>
            {onSingle && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    className="ml-auto"
                    variant="ghost"
                    size="icon-sm"
                    data-episode-menu=""
                    aria-label={`第 ${episode.seq_no ?? index + 1} 集操作`}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => onSingle(index)}>
                    单集阅读
                  </DropdownMenuItem>
                  {onReview && (
                    <DropdownMenuItem
                      onSelect={() =>
                        onReview(episode.id, () =>
                          restoreEpisode(index, episode.id),
                        )
                      }
                    >
                      出场核对
                    </DropdownMenuItem>
                  )}
                  {onProceed && (
                    <>
                      <DropdownMenuItem
                        onSelect={() => onProceed(episode, "agent")}
                      >
                        精读本集
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => onProceed(episode, "board")}
                      >
                        进入本集制作
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {lockedIDs.includes(episode.id) && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="资产已拆解，本集剧本不可修改"
                  >
                    <LockKeyhole />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>资产已拆解，本集剧本不可修改</TooltipContent>
              </Tooltip>
            )}
          </Typeset>
          <CollapsibleContent className="py-2 pl-2 sm:pl-8">
            {book ? (
              <Body episode={episode} value={book[index]!.lines.join("\n")} />
            ) : (
              <EpisodeBody
                episode={episode}
                scope={[owner, projectID, version]}
              />
            )}
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  );
}

export function EpisodeBody({
  episode,
  scope,
}: {
  episode: ConfirmedEpisode;
  scope: [owner: string, projectID: string, version: string];
}) {
  const [, projectID, version] = scope;
  const { span_start: start, span_end: end } = episode;
  const text = useSWR(
    [...scope, "script-version-text", start, end],
    async () => {
      if (
        start === undefined ||
        end === undefined ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start
      ) {
        throw new RequestError("invalid_receipt");
      }
      const parts: string[] = [];
      for (let from = start; from < end; from += maxScalarRead) {
        const to = Math.min(from + maxScalarRead, end);
        const result = await getScriptVersionSourceText({
          pid: projectID,
          vid: version,
          from,
          to,
        });
        if (
          result.script_version_id !== version ||
          result.span_start !== from ||
          result.span_end !== to ||
          typeof result.text !== "string"
        ) {
          throw new RequestError("invalid_receipt");
        }
        parts.push(result.text);
      }
      return parts.join("");
    },
    { shouldRetryOnError: false },
  );

  if (text.error) {
    return (
      <div className="flex items-center gap-2">
        <Typeset role="alert">无法读取本集正文</Typeset>
        <Button size="sm" variant="ghost" onClick={() => void text.mutate()}>
          重试
        </Button>
      </div>
    );
  }
  if (text.data === undefined)
    return <Typeset role="status">正在读取本集正文…</Typeset>;
  return <Body episode={episode} value={text.data} />;
}
function Body({
  episode,
  value,
}: {
  episode: ConfirmedEpisode;
  value: string;
}) {
  const firstBreak = value.indexOf("\n");
  const body =
    firstBreak >= 0 &&
    layoutLine(value.slice(0, firstBreak)) === layoutLine(episode.title ?? "")
      ? value.slice(firstBreak + 1).trimStart()
      : value;
  if (/^#{1,6}\s/m.test(value) && body) return <ScriptReading text={body} />;
  return (
    <Typeset className="text-section leading-relaxed wrap-anywhere whitespace-pre-wrap">
      {body || "本集暂无正文。"}
    </Typeset>
  );
}
