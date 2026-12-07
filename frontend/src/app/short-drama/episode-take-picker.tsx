"use client";
import { useState } from "react";
import useSWR from "swr";
import { listMediaAssets } from "@/api/media";
import { OptionSelect } from "@/components/ui/option-select";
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
      <OptionSelect
        label={`${title}的${label}`}
        size="sm"
        value={id}
        disabled={disabled || !valid?.length}
        placeholder="请选择"
        options={[
          { value: "", label: "请选择" },
          ...(valid ?? []).flatMap((asset) => {
            if (!asset.id) return [];
            const name =
              asset.file_name?.trim() ||
              `项目${label} · ${asset.id.slice(0, 8)}`;
            const duration = asset.duration_ms
              ? ` · ${asset.duration_ms / 1000} 秒`
              : "";
            return [{ value: asset.id, label: name + duration }];
          }),
        ]}
        onValueChange={setID}
      />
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
