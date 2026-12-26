"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { toast } from "@/components/feedback/notification";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import { Camera, ImageIcon, Star, Trash2, Download, Plus } from "lucide-react";
import { downloadMediaOriginal, uploadMediaAsset } from "@/api/media";
import { RequestError, type RequestContext } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogContent,
} from "@/components/ui/dialog";

import { ProjectMediaPreview } from "@/components/media/project-media";
import { mediaError } from "@/components/media/library";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { isProjectID } from "@/components/projects/project";
import {
  directorOutputEdit,
  directorSaveError,
  type CommitDirectorOutput,
} from "./director-output";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { type Director } from "./director-model.ts";
import {
  activeDirectorScene,
  validateDirectorDocument,
} from "./director-workspaces.ts";
import { addDirectorOutputs } from "./director-output-nodes.ts";
// Saved gallery names may still carry the pre-transcode WebM extension.
// The downloaded response MIME describes the actual bytes, without renaming the shot.
const downloadExtensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};
function directorDownloadName(name: string, mime: string) {
  const extension = downloadExtensions[mime.split(";")[0].trim().toLowerCase()];
  return extension
    ? `${name.replace(/\.(?:png|jpe?g|webp|gif|mp4|webm|mov)$/i, "")}.${extension}`
    : name;
}
type Capture = {
  id: string;
  key: string;
  file: File;
  url: string;
  baseline: API.DirectorConfig;
  epoch: string;
  shotID: string;
  name: string;
  createdAt: string;
  asset?: API.AssetSummary;
  next?: API.DirectorConfig;
};
export function DirectorCapture({
  client,
  nodeID,
  projectID,
  scene,
  capture,
  disabled,
  onPause,
  onCommit,
  onError,
}: {
  client: CanvasYjsLiveSession;
  nodeID: string;
  projectID: string;
  scene: Director;
  capture: (() => Promise<Blob>) | null;
  disabled: boolean;
  onCommit?: CommitDirectorOutput;
  onPause: () => void;
  onError: (message: string) => void;
}) {
  const [pending, setPending] = useState<Capture | null>(null),
    [busy, setBusy] = useState(false),
    [reviewed, setReviewed] = useState(false),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState("");
  const active = useRef(false),
    alive = useRef(true),
    requests = useRef(new Set<AbortController>());
  useEffect(() => {
    alive.current = true;
    const controllers = requests.current;
    return () => {
      alive.current = false;
      for (const controller of controllers) controller.abort();
    };
  }, []);
  const pendingURL = pending?.url;
  useEffect(() => {
    if (pendingURL) return () => URL.revokeObjectURL(pendingURL);
  }, [pendingURL]);
  const output = () =>
    directorOutputEdit(
      client,
      nodeID,
      projectID,
      () => alive.current,
      "重新拍摄",
      onCommit,
    );
  async function shoot() {
    const { guard, prepare } = output();
    if (active.current || disabled || !capture) return;
    active.current = true;
    setBusy(true);
    setError("");
    onPause();
    try {
      const { epoch, baseline } = await prepare(scene);
      const blob = await capture();
      guard(baseline, epoch);
      if (blob.type !== "image/png" || !blob.size)
        throw new Error("机位图片无效");
      const shot = scene.shots.find((s) => s.id === scene.active_shot_id)!;
      const name = [...`${shot.name} 拍摄`].slice(0, 128).join("");
      setPending({
        id: crypto.randomUUID(),
        key: crypto.randomUUID(),
        file: new File([blob], `${name}.png`, { type: "image/png" }),
        url: URL.createObjectURL(blob),
        baseline,
        epoch,
        shotID: shot.id,
        name,
        createdAt: new Date().toISOString(),
      });
      setReviewed(false);
      setLoaded(false);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : "拍摄失败");
    } finally {
      active.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function publish() {
    const { guard, commit, confirm } = output();
    if (active.current || !pending || !reviewed || !loaded) return;
    active.current = true;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    requests.current.add(controller);
    try {
      if (pending.next) {
        await confirm(pending.next, pending.epoch);
        if (alive.current) setPending(null);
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
            signal: controller.signal,
            headers: { "Idempotency-Key": pending.key },
          },
        );
        asset = receipt.asset;
        if (
          !asset ||
          !isProjectID(asset.id) ||
          asset.project_id !== projectID ||
          asset.kind !== "image"
        )
          throw new Error("图片上传回执不匹配");
        if (alive.current)
          setPending((current) =>
            current?.id === pending.id ? { ...current, asset } : current,
          );
      }
      const next = commit(pending, asset, {
        id: pending.id,
        asset_id: asset.id!,
        name: pending.name,
        created_at: pending.createdAt,
      });
      if (!next) {
        if (alive.current) {
          setPending(null);
          toast.info("该素材已在当前镜头中");
        }
        return;
      }
      if (alive.current)
        setPending((current) =>
          current?.id === pending.id ? { ...current, next } : current,
        );
      await confirm(next, pending.epoch);
      if (alive.current) setPending(null);
    } catch (cause) {
      if (alive.current) setError(directorSaveError(cause));
    } finally {
      requests.current.delete(controller);
      active.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <>
      <Button
        title="拍摄"
        variant="secondary"
        size="sm"
        disabled={disabled || busy || !capture}
        onClick={() => void shoot()}
      >
        <Camera />
        <span className="max-lg:sr-only">拍摄</span>
      </Button>
      <Dialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open && !busy) setPending(null);
        }}
      >
        <DialogContent
          data-canvas-no-zoom
          onMouseDown={(event) => event.stopPropagation()}
          className="max-w-3xl"
        >
          <DialogHeader>
            <DialogTitle>检查机位图片</DialogTitle>
            <DialogDescription>
              确认当前机位画面、素材使用权限，且不含需要授权的真人素材后保存到镜头素材。
            </DialogDescription>
          </DialogHeader>
          {pending && (
            <Image
              src={pending.url}
              width={1920}
              height={1080}
              unoptimized
              alt="实际机位拍摄图片"
              className="max-h-[55vh] w-full object-contain"
              onLoad={(event) =>
                setLoaded(
                  event.currentTarget.naturalWidth > 0 &&
                    event.currentTarget.naturalHeight > 0,
                )
              }
              onError={() => {
                setLoaded(false);
                setError("拍摄图片无法显示");
              }}
            />
          )}
          {error && <FeedbackToast message={error} />}
          <Label className="flex items-center gap-2">
            <Checkbox
              checked={reviewed}
              disabled={!loaded || busy}
              onCheckedChange={(value) => setReviewed(value === true)}
            />
            我已检查画面和素材使用权限
          </Label>
          <Button
            disabled={busy || !loaded || !reviewed}
            onClick={() => void publish()}
          >
            {busy
              ? "正在保存…"
              : pending?.next
                ? "重新确认保存结果"
                : "保存到镜头素材"}
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
function galleryShotKey(
  scene: Pick<Director, "id" | "mode" | "active_shot_id">,
) {
  return `${scene.id}:${scene.mode}:${scene.active_shot_id}`;
}

function galleryDirectorConfig(
  view: ReturnType<CanvasYjsLiveSession["getSnapshot"]> | undefined,
  nodeID: string | undefined,
) {
  return view?.document?.nodes.find((node) => node.id === nodeID)?.serviceData
    ?.config?.director;
}

function readGalleryScene(config: API.DirectorConfig | undefined) {
  if (!config) return null;
  try {
    return activeDirectorScene(validateDirectorDocument(config));
  } catch {
    return null;
  }
}

function sameShotAsset(a: API.DirectorScreenshot, b: API.DirectorScreenshot) {
  return (
    a.id === b.id &&
    a.asset_id === b.asset_id &&
    (a.kind || "image") === (b.kind || "image")
  );
}

export function DirectorGallery({
  client,
  nodeID,
  scene,
  projectID,
  context,
  disabled,
  onChange,
}: {
  client?: CanvasYjsLiveSession;
  nodeID?: string;
  scene: Director;
  projectID: string;
  context: RequestContext;
  disabled: boolean;
  onChange: (
    scene: Director,
    baseline: API.DirectorConfig,
    epoch: string,
  ) => void;
}) {
  const [opening, setOpening] = useState<{
    controller: AbortController;
    epoch?: string | null;
    shotKey: string;
    client?: CanvasYjsLiveSession;
    context: RequestContext;
    projectID: string;
    nodeID?: string;
  } | null>(null);
  const shot = scene.shots.find((s) => s.id === scene.active_shot_id)!;
  const shotKey = galleryShotKey(scene);
  const visible =
    !!opening &&
    !opening.controller.signal.aborted &&
    opening.shotKey === shotKey &&
    opening.client === client &&
    opening.context === context &&
    opening.projectID === projectID &&
    opening.nodeID === nodeID &&
    context.isCurrent();
  const [selectionShot, setSelectionShot] = useState(shotKey);
  const [added, setAdded] = useState(0);
  const [selection, setSelection] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  function choose(items: string[]) {
    setAdded(0);
    setSelection(items);
  }
  if (selectionShot !== shotKey) {
    setSelectionShot(shotKey);
    setSelection([]);
  }
  if (opening && !visible) {
    setOpening(null);
    setBusy(false);
  }
  const request = useRef<{
    controller: AbortController;
    action: "add" | "download";
  } | null>(null);
  const closeGallery = () => opening?.controller.abort();
  useLayoutEffect(() => {
    if (!opening) return;
    const { client, context, nodeID } = opening;
    const close = () => opening.controller.abort();
    const retire = () => {
      request.current = null;
      setOpening(null);
      setBusy(false);
    };
    opening.controller.signal.addEventListener("abort", retire, { once: true });
    let lastConfig: API.DirectorConfig | undefined;
    const inspect = () => {
      if (!client) return;
      const view = client.getSnapshot();
      const config = galleryDirectorConfig(view, nodeID);
      if (client.getDocumentEpoch() !== opening.epoch || !config) {
        close();
        return;
      }
      if (config !== lastConfig) {
        const current = readGalleryScene(config);
        if (!current || galleryShotKey(current) !== opening.shotKey) {
          close();
          return;
        }
        lastConfig = config;
      }
      const operation = request.current;
      if (operation?.action === "add" && (!view.writable || view.migration)) {
        request.current = null;
        operation.controller.abort();
        setBusy(false);
      }
    };
    const unsubscribe = client?.subscribe(inspect);
    context.signal.addEventListener("abort", close, { once: true });
    if (context.isCurrent()) inspect();
    else close();
    return () => {
      unsubscribe?.();
      context.signal.removeEventListener("abort", close);
      opening.controller.signal.removeEventListener("abort", retire);
      request.current = null;
      close();
    };
  }, [opening]);

  // Older projects can contain multiple captures of one asset in a shot.
  // Keep its first stable ID for selection, downloads and canvas insertion.
  const images = (shot.screenshots ?? []).filter(
    (image, index, all) =>
      all.findIndex((item) => item.asset_id === image.asset_id) === index,
  );
  const chosen = images.filter((image) => selection.includes(image.id!));
  async function run(action: "add" | "download") {
    if (
      !opening ||
      opening.controller.signal.aborted ||
      client?.getDocumentEpoch() !== opening.epoch ||
      !context.isCurrent() ||
      request.current ||
      !chosen.length ||
      (action === "add" && disabled)
    )
      return;
    const controller = new AbortController();
    const operation = { controller, action };
    request.current = operation;
    const signal = AbortSignal.any([
      context.signal,
      opening.controller.signal,
      controller.signal,
    ]);
    setBusy(true);
    setError("");
    try {
      const view = client?.getSnapshot();
      const baseline = galleryDirectorConfig(view, nodeID);
      const current = readGalleryScene(baseline);
      if (client && (!current || galleryShotKey(current) !== opening.shotKey)) {
        closeGallery();
        return;
      }
      const currentShot = current?.shots.find(
        (shot) => shot.id === current.active_shot_id,
      );
      if (
        currentShot &&
        chosen.some(
          (chosenImage) =>
            !currentShot.screenshots?.some((image) =>
              sameShotAsset(chosenImage, image),
            ),
        )
      )
        throw new Error("镜头素材已变化，请重新选择");
      if (action === "add") {
        const { epoch } = opening;
        if (
          !client ||
          !nodeID ||
          !baseline ||
          !epoch ||
          !view?.writable ||
          view.migration
        )
          throw new Error("画布当前不可写");
        const grants = await Promise.all(
          chosen.map((image) =>
            readProjectMediaPreview(projectID, image.asset_id!, signal, {
              expected: { kind: image.kind || "image" },
              allowDevelopmentURL: true,
            }),
          ),
        );
        signal.throwIfAborted();
        await addDirectorOutputs(
          client,
          {
            context,
            nodeID,
            projectID,
            baseline,
            epoch,
            shotKey: opening.shotKey,
          },
          grants.map(({ asset }, index) => ({
            asset,
            outputID: chosen[index].id!,
          })),
          signal,
        );
        signal.throwIfAborted();
        setAdded(chosen.length);
        setSelection([]);
      } else
        for (const image of chosen) {
          const blob = await downloadMediaOriginal(
            { pid: projectID, asset_id: image.asset_id! },
            { signal, responseType: "blob" },
          );
          signal.throwIfAborted();
          const url = URL.createObjectURL(blob),
            link = document.createElement("a");
          link.href = url;
          link.download = directorDownloadName(
            image.name || "镜头素材",
            blob.type,
          );
          try {
            link.click();
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
        }
    } catch (cause) {
      if (!signal.aborted)
        setError(
          cause instanceof RequestError
            ? mediaError(cause)
            : cause instanceof Error
              ? cause.message
              : "操作失败",
        );
    } finally {
      if (request.current === operation) {
        request.current = null;
        setBusy(false);
      }
      controller.abort();
    }
  }
  function editShotAsset(
    selected: API.DirectorScreenshot,
    action: "cover" | "remove",
  ) {
    if (
      !opening?.epoch ||
      opening.controller.signal.aborted ||
      !context.isCurrent() ||
      !client ||
      disabled ||
      client.getDocumentEpoch() !== opening.epoch
    )
      return;
    const view = client.getSnapshot();
    if (!view.writable || view.migration) return;
    const baseline = galleryDirectorConfig(view, nodeID);
    const current = readGalleryScene(baseline);
    if (!baseline || !current || galleryShotKey(current) !== opening.shotKey)
      return;
    const liveShot = current.shots.find(
      (item) => item.id === current.active_shot_id,
    );
    if (
      !liveShot?.screenshots?.some((image) => sameShotAsset(image, selected))
    ) {
      setError("镜头素材已变化，请重新选择");
      return;
    }
    if (action === "cover") {
      if (selected.kind === "video") return;
      current.cover = { shot_id: shot.id, asset_id: selected.asset_id };
    } else {
      const displayed = shot.screenshots?.filter(
        (image) => image.asset_id === selected.asset_id,
      );
      liveShot.screenshots = liveShot.screenshots.filter(
        (image) => !displayed?.some((item) => sameShotAsset(item, image)),
      );
      if (
        current.cover?.shot_id === shot.id &&
        current.cover.asset_id === selected.asset_id &&
        !liveShot.screenshots.some(
          (image) => image.asset_id === selected.asset_id,
        )
      )
        delete current.cover;
    }
    onChange(current, baseline, opening.epoch);
  }

  return (
    <Dialog
      open={visible}
      onOpenChange={(open) => {
        if (!open) closeGallery();
        else if (context.isCurrent()) {
          setAdded(0);
          setBusy(false);
          setError("");
          setOpening({
            controller: new AbortController(),
            epoch: client?.getDocumentEpoch(),
            shotKey,
            client,
            context,
            projectID,
            nodeID,
          });
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          title="镜头素材"
          variant="ghost"
          size="sm"
          aria-disabled={!context.isCurrent()}
        >
          <ImageIcon />
          <span className="max-lg:sr-only">镜头素材</span>
        </Button>
      </DialogTrigger>
      {opening && visible && (
        <DialogContent
          aria-describedby={undefined}
          data-canvas-no-zoom
          onMouseDown={(event) => event.stopPropagation()}
          className="max-w-4xl"
        >
          <DialogHeader>
            <DialogTitle>{shot.name} · 镜头素材</DialogTitle>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Label>
              <Checkbox
                checked={!!images.length && chosen.length === images.length}
                disabled={busy || !images.length}
                onCheckedChange={(value) =>
                  choose(value ? images.map((image) => image.id!) : [])
                }
              />
              全选
            </Label>
            <Button
              variant="outline"
              disabled={busy || !chosen.length}
              onClick={() => void run("download")}
            >
              <Download />
              下载
            </Button>
            <Button
              disabled={disabled || busy || !chosen.length || !client}
              onClick={() => void run("add")}
            >
              <Plus />
              添加到画布
            </Button>
          </div>
          {added > 0 && !chosen.length && !error && (
            <p role="status" className="text-xs text-muted-foreground">
              已添加 {added} 项素材到画布
            </p>
          )}
          {error && <FeedbackToast message={error} />}
          <div className="grid max-h-[65vh] grid-cols-2 gap-4 overflow-auto">
            {images.map((image) => (
              <div key={image.id} className="space-y-2">
                <Label>
                  <Checkbox
                    aria-label={`选择 ${image.name}`}
                    checked={selection.includes(image.id!)}
                    disabled={busy}
                    onCheckedChange={(value) =>
                      choose(
                        value
                          ? [...selection, image.id!]
                          : selection.filter((id) => id !== image.id),
                      )
                    }
                  />
                  {image.name}
                </Label>
                <div className="relative aspect-video overflow-hidden rounded-md bg-[var(--canvas-director-background)]">
                  <ProjectMediaPreview
                    projectID={projectID}
                    id={image.asset_id!}
                    kind={image.kind === "video" ? "video" : "image"}
                    owner={{ context, signal: opening.controller.signal }}
                    large
                  />
                </div>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs">
                    {image.name}
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`设为封面 ${image.name}`}
                    aria-pressed={
                      scene.cover?.shot_id === shot.id &&
                      scene.cover.asset_id === image.asset_id
                    }
                    disabled={disabled || image.kind === "video"}
                    onClick={() => editShotAsset(image, "cover")}
                  >
                    <Star />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`移除素材 ${image.name}`}
                    disabled={disabled}
                    onClick={() => editShotAsset(image, "remove")}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          {!images.length && (
            <p className="py-10 text-center text-sm text-muted-foreground">
              还没有拍摄的镜头素材
            </p>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
