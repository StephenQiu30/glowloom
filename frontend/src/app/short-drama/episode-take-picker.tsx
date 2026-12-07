"use client";
import { useState } from "react";
import useSWR from "swr";
import { listMediaAssets } from "@/api/media";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { isProjectID } from "@/components/projects/project";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";

export function EpisodeTakePicker({
  projectID,
  owner,
  disabled,
  title,
  onAdopt,
  kind = "video",
}: {
  projectID: string;
  owner: string;
  kind?: "image" | "video";
  disabled: boolean;
  title: string;
  onAdopt: (id: string, revision: number) => void;
}) {
  const label = kind === "video" ? "视频" : "参考图";
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const [id, setID] = useState("");
  const list = useSWR(
    open ? [owner, projectID, "episode-media", kind, cursor] : null,
    () =>
      listMediaAssets({
        pid: projectID,
        kind,
        cursor,
        limit: DEFAULT_PAGE_SIZE,
      }),
  );
  const valid = list.data?.items?.filter(
    (a) => a.kind === kind && a.project_id === projectID && isProjectID(a.id),
  );
  const video = valid?.find((a) => a.id === id);
  if (!open)
    return (
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        选择项目{label}
      </Button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Label>
        {title}的{label}{" "}
        <NativeSelect
          value={id}
          disabled={disabled}
          onChange={(e) => setID(e.target.value)}
        >
          <NativeSelectOption value="">请选择</NativeSelectOption>
          {valid?.map((a) => (
            <NativeSelectOption key={a.id} value={a.id}>
              {a.file_name?.trim() || `项目${label} · ${a.id?.slice(0, 8)}`}
              {a.duration_ms ? ` · ${a.duration_ms / 1000} 秒` : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Label>
      {list.error && (
        <Button size="sm" onClick={() => void list.mutate()}>
          重新读取{label}
        </Button>
      )}
      {cursor && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setCursor(undefined);
            setID("");
          }}
        >
          返回首页
        </Button>
      )}
      {list.data?.next_cursor && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setCursor(list.data?.next_cursor);
            setID("");
          }}
        >
          更多{label}
        </Button>
      )}
      <Button
        size="sm"
        disabled={disabled || !video?.revision}
        onClick={() => {
          if (video?.id && video.revision) {
            onAdopt(video.id, video.revision);
            setOpen(false);
          }
        }}
      >
        采用此{label}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        取消
      </Button>
    </div>
  );
}
