"use client";
import { Typeset } from "@/components/ui/typeset";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { toast } from "@/components/feedback/notification";
import { useEffect, useRef, useState } from "react";
import { Film, Download } from "lucide-react";
import { uploadMediaAsset } from "@/api/media";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/components/ui/dialog";

import {
  SelectGroup,
  Select,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import type { Director } from "./director-model";
import type {
  DirectorVideoExporter,
  DirectorVideoOptions,
} from "./director-video-output.ts";
import {
  directorOutputEdit,
  directorSaveError,
  type CommitDirectorOutput,
} from "./director-output";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
type Pending = {
  file: File;
  url: string;
  baseline: API.DirectorConfig;
  epoch: string;
  id: string;
  key: string;
  created: string;
  shotID: string;
  asset?: API.AssetSummary;
  next?: API.DirectorConfig;
};
function Choice({
  label,
  value,
  items,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  items: [string, string][];
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <Label>
      {label}
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {items.map(([id, name]) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Label>
  );
}
export function DirectorVideoDialog({
  client,
  nodeID,
  projectID,
  scene,
  exporter,
  disabled,
  onBusy,
  onCommit,
}: {
  client: CanvasYjsLiveSession;
  nodeID: string;
  projectID: string;
  scene: Director;
  exporter: DirectorVideoExporter | null;
  disabled: boolean;
  onCommit?: CommitDirectorOutput;
  onBusy: (busy: boolean) => void;
}) {
  const shot = scene.shots.find((item) => item.id === scene.active_shot_id)!;
  const [open, setOpen] = useState(false),
    [options, setOptions] = useState<DirectorVideoOptions>({
      camera: shot.camera_id,
      duration: shot.duration,
      fps: shot.fps,
      longEdge: 1920,
      aspect:
        scene.aspect_ratio && scene.aspect_ratio !== "adaptive"
          ? scene.aspect_ratio
          : "16:9",
      quality: "high",
      clay: false,
    }),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [error, setError] = useState(""),
    [pending, setPending] = useState<Pending | null>(null),
    [reviewed, setReviewed] = useState(false),
    [loaded, setLoaded] = useState(false);
  const controller = useRef<AbortController | null>(null),
    alive = useRef(true),
    active = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  const url = pending?.url;
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  function finishSave(duplicate = false) {
    if (!alive.current) return;
    setPending(null);
    setOpen(false);
    if (duplicate) toast.info("该素材已在当前镜头中");
    else toast.success("视频已保存到镜头素材");
  }
  async function run(publish: boolean) {
    const { guard, prepare, commit, confirm } = directorOutputEdit(
      client,
      nodeID,
      projectID,
      () => alive.current,
      "重新导出",
      onCommit,
    );

    if (active.current || disabled || !exporter) return;
    active.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    const request = new AbortController();
    controller.current = request;
    try {
      if (publish) {
        if (!pending || !reviewed || !loaded)
          throw new Error("请先查看并确认视频");
        if (pending.next) {
          await confirm(pending.next, pending.epoch);
          finishSave();
          return;
        }
        guard(pending.baseline, pending.epoch);
        let asset = pending.asset;
        if (!asset) {
          const receipt = await uploadMediaAsset(
            { pid: projectID },
            { local_review_confirmed: true },
            pending.file,
            {
              signal: request.signal,
              headers: { "Idempotency-Key": pending.key },
            },
          );
          asset = receipt.asset;
          if (
            !asset?.id ||
            asset.project_id !== projectID ||
            asset.kind !== "video"
          )
            throw new Error("视频上传回执无效");
          if (alive.current) setPending({ ...pending, asset });
        }
        const next = commit(pending, asset, {
          id: pending.id,
          asset_id: asset.id!,
          name: pending.file.name,
          created_at: pending.created,
          kind: "video",
        });
        if (!next) {
          finishSave(true);
          return;
        }
        if (alive.current) setPending({ ...pending, asset, next });
        await confirm(next, pending.epoch);
        finishSave();
      } else {
        const { epoch, baseline } = await prepare(scene);
        setProgress(0);
        const blob = await exporter(options, request.signal, (value) => {
          guard(baseline, epoch);
          if (alive.current) setProgress(value);
        });
        guard(baseline, epoch);
        request.signal.throwIfAborted();
        const file = new File([blob], `${shot.name.slice(0, 100)}.webm`, {
          type: blob.type,
        });
        setPending({
          file,
          url: URL.createObjectURL(blob),
          baseline,
          epoch,
          id: crypto.randomUUID(),
          key: crypto.randomUUID(),
          created: new Date().toISOString(),
          shotID: shot.id,
        });
        setReviewed(false);
        setLoaded(false);
      }
    } catch (cause) {
      if (alive.current)
        setError(
          request.signal.aborted
            ? "已取消导出"
            : publish
              ? directorSaveError(cause)
              : cause instanceof Error
                ? cause.message
                : "导出失败",
        );
    } finally {
      active.current = false;
      controller.current = null;
      if (alive.current) {
        setBusy(false);
        onBusy(false);
      }
    }
  }
  return (
    <>
      <Button
        title="导出视频"
        variant="secondary"
        size="sm"
        disabled={disabled || !exporter || scene.mode !== "dynamic"}
        onClick={() => {
          if (!pending) {
            setOptions((previous) => ({
              ...previous,
              camera: shot.camera_id,
              duration: shot.duration,
              fps: shot.fps,
              aspect:
                scene.aspect_ratio && scene.aspect_ratio !== "adaptive"
                  ? scene.aspect_ratio
                  : "16:9",
            }));
            setError("");
          }
          setOpen(true);
        }}
      >
        <Film />
        <span className="max-lg:sr-only">导出视频</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="sm:max-w-xl" data-canvas-no-zoom>
          <DialogTitle>导出视频</DialogTitle>
          <DialogDescription>
            按指定帧率输出机位画面，查看成片后可保存到镜头素材。
          </DialogDescription>
          {pending ? (
            <>
              <video
                className="max-h-72 w-full"
                src={pending.url}
                controls
                onLoadedData={() => setLoaded(true)}
                onError={() => setError("视频无法播放，请重新导出")}
              />
              <Label>
                <Checkbox
                  checked={reviewed}
                  disabled={!loaded || busy}
                  onCheckedChange={(value) => setReviewed(value === true)}
                />
                已查看视频并确认保存
              </Label>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" asChild>
                  <a download={pending.file.name} href={pending.url}>
                    <Download />
                    下载 WebM
                  </a>
                </Button>
                <Button
                  disabled={busy || disabled || !reviewed || !loaded}
                  onClick={() => void run(true)}
                >
                  {busy
                    ? "正在保存…"
                    : pending.next
                      ? "重新确认保存结果"
                      : "保存到镜头素材"}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setPending(null)}
                >
                  重新导出
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4">
                <Choice
                  label="机位来源"
                  value={options.camera}
                  disabled={busy}
                  items={[
                    ["sequence", "按镜头顺序"],
                    ...scene.cameras.map((camera): [string, string] => [
                      camera.id,
                      camera.name,
                    ]),
                  ]}
                  onChange={(camera) =>
                    setOptions((previous) => ({
                      ...previous,
                      camera,
                      duration:
                        camera === "sequence"
                          ? scene.shots.reduce(
                              (total, item) => total + item.duration,
                              0,
                            )
                          : shot.duration,
                    }))
                  }
                />
                <Choice
                  label="画幅"
                  value={options.aspect}
                  disabled={busy}
                  items={["1:1", "4:3", "3:4", "16:9", "9:16", "2.39:1"].map(
                    (r) => [r, r],
                  )}
                  onChange={(aspect) => setOptions({ ...options, aspect })}
                />
                <Choice
                  label="长边像素"
                  value={String(options.longEdge)}
                  disabled={busy}
                  items={[
                    ["1280", "1280"],
                    ["1920", "1920"],
                  ]}
                  onChange={(v) =>
                    setOptions({ ...options, longEdge: Number(v) })
                  }
                />
                <Choice
                  label="帧率"
                  value={String(options.fps)}
                  disabled={busy}
                  items={[24, 25, 30, 50, 60].map((v) => [
                    String(v),
                    `${v} fps`,
                  ])}
                  onChange={(v) => setOptions({ ...options, fps: Number(v) })}
                />
                <Label>
                  时长（秒）
                  <Input
                    type="number"
                    min={0.1}
                    max={3600}
                    step={0.1}
                    value={options.duration}
                    disabled={busy}
                    onChange={(e) =>
                      setOptions({
                        ...options,
                        duration: Number(e.target.value),
                      })
                    }
                  />
                </Label>
                <Choice
                  label="清晰度"
                  value={options.quality}
                  disabled={busy}
                  items={[
                    ["standard", "标准"],
                    ["high", "高清"],
                  ]}
                  onChange={(quality) =>
                    setOptions({
                      ...options,
                      quality: quality as "standard" | "high",
                    })
                  }
                />
              </div>
              <Label>
                <Checkbox
                  checked={options.clay}
                  disabled={busy}
                  onCheckedChange={(value) =>
                    setOptions({ ...options, clay: value === true })
                  }
                />
                简化材质
              </Label>
              {busy ? (
                <div>
                  <Progress
                    className="w-full"
                    value={progress * 100}
                    aria-label="视频导出进度"
                  />
                  <Typeset>{Math.round(progress * 100)}%</Typeset>
                  <Button
                    variant="outline"
                    onClick={() => controller.current?.abort()}
                  >
                    取消导出
                  </Button>
                </div>
              ) : (
                <Button disabled={disabled} onClick={() => void run(false)}>
                  开始导出
                </Button>
              )}
            </>
          )}
          {error && <FeedbackToast message={error} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
