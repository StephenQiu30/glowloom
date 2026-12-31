"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import {
  Music,
  FolderOpen,
  Music2,
  Pause,
  Play,
  Plus,
  Search,
  Upload,
} from "lucide-react";
import { useMediaSource } from "@/components/media/use-media-source";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Item, ItemActions, ItemGroup } from "@/components/ui/item";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import library from "@public/cinema/scores/manifest.json";
import { toast } from "@/components/feedback/notification";
import { timelineRulerTime } from "./timeline-model";
import type { TimelineMedia } from "./timeline-preview";

type Score = (typeof library.tracks)[number];
const categories = [
  "全部",
  "项目音乐",
  ...new Set(library.tracks.map((score) => score.mood)),
];
type Track = {
  id: string;
  name: string;
  url: string;
  duration?: number;
  signal?: AbortSignal;
  score?: Score;
};
type Props = {
  sources: string[];
  media: Record<string, TimelineMedia>;
  disabled: boolean;
  playing: boolean;
  onPause: () => void;
  onImport: (kind: "music-library" | "music-upload") => void;
  onAdd: (assetID: string) => void;
  onScore: (file: File) => void;
};
export function TimelineMusicPanel({
  sources,
  media,
  disabled,
  playing,
  onPause,
  onImport,
  onAdd,
  onScore,
}: Props) {
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState("");
  const [category, setCategory] = useState(categories[0]);
  const [loading, setLoading] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [disabled]);
  const audio: Track[] = sources.flatMap((id) => {
    const item = media[id];
    if (item?.asset.kind !== "audio") return [];
    return [
      {
        id,
        name: item.asset.file_name || "音频素材",
        duration: item.asset.duration_ms,
        url: item.url,
        signal: item.signal,
      },
    ];
  });
  const scores: Track[] = library.tracks.map((score) => ({
    id: score.id,
    name: score.title,
    duration: score.durationMS,
    url: score.file,
    score,
  }));
  const query = search.trim().toLowerCase();
  const tracks = [...scores, ...audio].filter(({ name, score }) => {
    if (category !== "全部" && category !== (score?.mood ?? "项目音乐"))
      return false;
    const tags = score
      ? [name, score.mood, score.instrument, score.tempo, library.source]
      : [name];
    return tags.join(" ").toLowerCase().includes(query);
  });
  if (playing && preview) setPreview("");
  const current = !playing ? tracks.find((t) => t.id === preview) : undefined;
  const bind = useMediaSource<HTMLAudioElement>(current?.url, current?.signal);
  async function add(track: Track) {
    if (disabled || request.current) return;
    setPreview("");
    onPause();
    if (!track.score) {
      onAdd(track.id);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setLoading(track.id);
    try {
      // eslint-disable-next-line no-restricted-syntax -- The score is a bundled public MP3, never a business endpoint.
      const response = await fetch(track.score.file, {
        signal: controller.signal,
        mode: "same-origin",
      });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!blob.size || !blob.type.startsWith("audio/")) throw new Error();
      controller.signal.throwIfAborted();
      onScore(new File([blob], track.name + ".mp3", { type: blob.type }));
    } catch {
      if (!controller.signal.aborted) toast.error("配乐加载失败，请重试");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading("");
      }
    }
  }
  function open(kind: "music-library" | "music-upload") {
    setPreview("");
    onImport(kind);
  }
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <InputGroup className="min-w-0">
          <InputGroupInput
            type="search"
            aria-label="搜索音乐"
            placeholder="搜索音乐"
            value={search}
            onChange={(e) => {
              setPreview("");
              setSearch(e.target.value);
            }}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
        </InputGroup>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="导入音乐"
              disabled={disabled}
            >
              <Plus />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => open("music-upload")}>
                <Upload />
                本地上传
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => open("music-library")}>
                <FolderOpen />
                从项目选择
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ScrollArea className="w-full shrink-0">
        <ToggleGroup
          type="single"
          aria-label="音乐分类"
          spacing={1}
          size="sm"
          value={category}
          onValueChange={(value) => {
            if (value) {
              setPreview("");
              setCategory(value);
            }
          }}
        >
          {categories.map((tag) => (
            <ToggleGroupItem key={tag} value={tag}>
              {tag}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
      {tracks.length === 0 ? (
        <Empty className="gap-3 border-0 p-2">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Music2 />
            </EmptyMedia>
            <EmptyTitle>
              {query ? "未找到匹配的音乐" : "还没有项目音乐"}
            </EmptyTitle>
          </EmptyHeader>
          {query ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearch("");
                setCategory("全部");
              }}
            >
              清空筛选
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() => open("music-library")}
            >
              从项目选择
            </Button>
          )}
        </Empty>
      ) : (
        <ItemGroup aria-label="音乐列表" className="min-h-0 overflow-auto">
          {tracks.map((track) => {
            const { id, name, score, duration } = track;
            const active = current === track;
            return (
              <Item
                key={id}
                size="xs"
                variant={active ? "muted" : "default"}
                className="min-w-0 p-0"
              >
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={(active ? "停止试听 " : "试听 ") + name}
                  className="group/track h-auto min-w-0 flex-1 justify-start gap-2.5 p-1"
                  onClick={() => {
                    onPause();
                    setPreview(active ? "" : id);
                  }}
                >
                  <Avatar size="lg" className="rounded-md">
                    {score && (
                      <AvatarImage
                        src={score.cover}
                        alt=""
                        className="rounded-md object-cover"
                      />
                    )}
                    <AvatarFallback className="rounded-md">
                      <Music />
                    </AvatarFallback>
                    <span
                      className={
                        active
                          ? "absolute inset-0 grid place-items-center bg-background/80"
                          : "absolute inset-0 grid place-items-center bg-background/80 group-hover/track:opacity-100 group-focus-visible/track:opacity-100 pointer-fine:opacity-0"
                      }
                    >
                      {active ? <Pause /> : <Play />}
                    </span>
                  </Avatar>
                  <span className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left">
                    <Typeset as="span" className="w-full truncate">
                      {name}
                    </Typeset>
                    <Typeset
                      as="span"
                      variant="caption"
                      className="w-full truncate tabular-nums"
                    >
                      {duration ? timelineRulerTime(duration) : "音频"} ·{" "}
                      {score
                        ? score.mood + " · " + score.instrument
                        : "项目音乐"}
                    </Typeset>
                  </span>
                </Button>
                <ItemActions>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={"添加音乐 " + name + " 到时间线"}
                    disabled={disabled || !!loading}
                    onClick={() => void add(track)}
                  >
                    {loading === id ? (
                      <Spinner aria-label="加载配乐" />
                    ) : (
                      <Plus />
                    )}
                  </Button>
                </ItemActions>
                {active && (
                  <div className="flex w-full flex-col gap-1 px-1 pb-1">
                    {score && (
                      <Typeset as="span" variant="caption">
                        {library.source} · {score.tempo}
                      </Typeset>
                    )}
                    <audio
                      ref={bind}
                      aria-label={"试听播放器 " + name}
                      className="h-9 w-full"
                      controls
                      autoPlay
                      onEnded={() => setPreview("")}
                      onError={() => {
                        setPreview("");
                        toast.error("无法试听，请重新加载素材");
                      }}
                    />
                  </div>
                )}
              </Item>
            );
          })}
        </ItemGroup>
      )}
    </>
  );
}
