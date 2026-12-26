"use client";
import { useState } from "react";
import {
  AudioLines,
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
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { toast } from "@/components/feedback/notification";
import { timelineRulerTime } from "./timeline-model";
import type { TimelineMedia } from "./timeline-preview";

type Props = {
  sources: string[];
  media: Record<string, TimelineMedia>;
  disabled: boolean;
  playing: boolean;
  onPause: () => void;
  onImport: (kind: "music-library" | "music-upload") => void;
  onAdd: (assetID: string) => void;
};
export function TimelineMusicPanel({
  sources,
  media,
  disabled,
  playing,
  onPause,
  onImport,
  onAdd,
}: Props) {
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState("");
  const audio = sources.filter((id) => media[id]?.asset.kind === "audio");
  const tracks = audio.filter((id) =>
    (media[id].asset.file_name || "音频素材")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  if (playing && preview) setPreview("");
  const current =
    !playing && tracks.includes(preview) ? media[preview] : undefined;
  const bind = useMediaSource<HTMLAudioElement>(current?.url, current?.signal);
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
      {tracks.length === 0 ? (
        <Empty className="gap-3 border-0 p-2">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Music2 />
            </EmptyMedia>
            <EmptyTitle>
              {audio.length ? "未找到匹配的音乐" : "还没有音乐"}
            </EmptyTitle>
            {!audio.length && (
              <EmptyDescription>
                从项目中选择音频，或上传已获授权的音乐。
              </EmptyDescription>
            )}
          </EmptyHeader>
          {!audio.length && (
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
        <div className="flex flex-col gap-1 overflow-auto">
          {tracks.map((id) => {
            const source = media[id];
            const name = source.asset.file_name || "音频素材";
            const active = current === source;
            return (
              <div key={id} className="flex min-w-0 flex-col gap-1">
                <div className="flex items-center">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={(active ? "停止试听 " : "试听 ") + name}
                    className="h-auto min-w-0 flex-1 justify-start gap-3 py-2"
                    onClick={() => {
                      onPause();
                      setPreview(active ? "" : id);
                    }}
                  >
                    {active ? (
                      <Pause data-icon="inline-start" />
                    ) : (
                      <Play data-icon="inline-start" />
                    )}
                    <span className="flex min-w-0 flex-col items-start gap-1">
                      <span className="w-full truncate text-left">{name}</span>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                        <AudioLines />
                        {source.asset.duration_ms
                          ? timelineRulerTime(source.asset.duration_ms)
                          : "音频"}
                      </span>
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={"添加音乐 " + name + " 到时间线"}
                    disabled={disabled}
                    onClick={() => {
                      setPreview("");
                      onAdd(id);
                    }}
                  >
                    <Plus />
                  </Button>
                </div>
                {active && (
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
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
