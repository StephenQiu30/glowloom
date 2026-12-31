"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { BookOpen, Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { EpisodeBody } from "./script-episode-reader";
import { episodeSubtitle } from "./script-episode-directory";

export function ScriptAsset({
  title,
  episodes,
  scope,
  adopted,
  initial,
  open,
  close,
  locked,
  pending,
  failed,
}: {
  title: string;
  episodes: (API.Episode & { id: string })[];
  scope: [string, string, string];
  adopted: boolean;
  initial?: string;
  open: (id?: string) => void;
  close: () => void;
  locked?: boolean;
  pending?: boolean;
  failed?: boolean;
}) {
  const [selected, select] = useState(initial);
  const current = episodes.find((e) => e.id === selected) ?? episodes[0];
  return (
    <section
      aria-label="剧本资产预览"
      className="absolute top-1/2 left-1/2 z-10 flex h-[min(62%,38rem)] w-[min(27rem,90%)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border bg-card text-card-foreground shadow-lg"
    >
      <header className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
        <BookOpen className="size-4" />
        剧本原文
        <span className="flex-1" />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="打开剧本原文"
          title="打开剧本原文"
          disabled={locked}
          onClick={() => open(current?.id)}
        >
          <Maximize2 />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="收起剧本预览"
          onClick={close}
        >
          <X />
        </Button>
      </header>
      <div className="px-6 pb-3">
        <Typeset
          as="h2"
          className="line-clamp-3 text-lg leading-snug font-semibold wrap-anywhere"
          title={title}
        >
          {title}
        </Typeset>
        <Typeset variant="caption" className="mt-2">
          {adopted ? "已采用" : "剧本草稿"}
          {episodes.length > 0 && " · 共 " + episodes.length + " 集"}
        </Typeset>
      </div>
      {current ? (
        <>
          <div className="px-6 pb-2">
            <NativeSelect
              size="sm"
              className="max-w-full truncate"
              aria-label="剧本正文分集"
              value={current.id}
              onChange={(e) => select(e.target.value)}
            >
              {episodes.map((ep, i) => (
                <NativeSelectOption key={ep.id} value={ep.id}>
                  第 {ep.seq_no ?? i + 1} 集 ·{" "}
                  {episodeSubtitle(ep.title ?? "") || "未命名"}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div
            key={current.id}
            tabIndex={0}
            aria-label="剧本正文"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6 text-sm leading-6 wrap-anywhere [&_article]:text-sm! [&_article]:leading-6! [&_article_:is(h1,h2,h3)]:text-sm! [&_article_:is(h1,h2,h3)]:leading-6! [&_article_:is(h1,h2,h3)]:font-semibold!"
          >
            <EpisodeBody episode={current} scope={scope} />
          </div>
        </>
      ) : (
        <Typeset variant="muted" role="status" className="px-6">
          {failed
            ? "目录读取失败，请打开剧本核对"
            : pending
              ? "正在读取分集…"
              : "尚未确认分集，可打开剧本查看原文"}
        </Typeset>
      )}
    </section>
  );
}
