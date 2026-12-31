"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  useMemo,
  useRef,
  type Ref,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
} from "react";
import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import { Camera, Maximize2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProjectMediaThumbnail } from "@/components/media/project-media";
import { FieldError } from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  activeDirectorScene,
  validateDirectorDocument,
} from "./director-workspaces.ts";
import "./director.css";

export type CanvasDirectorProps = {
  client: CanvasYjsLiveSession;
  nodeID: string;
  canvasID: string;
  projectID: string;
  compact?: boolean;
  startWithStaging?: boolean;
  onExpand?: () => void;
  onClose?: () => void;
  returnLabel?: string;
  escapeRef?: Ref<() => void>;
};
// Keep a draggable card mounted while the much heavier renderer, model
// library and timeline are loaded on demand inside the dialog.
export function CanvasDirectorCard({
  Workspace,
  trigger,
  ...props
}: CanvasDirectorProps & {
  Workspace: ComponentType<CanvasDirectorProps>;
  trigger?: ReactElement;
}) {
  const escapeRef = useRef<(() => void) | null>(null);
  const stageTrigger = useRef<HTMLButtonElement | null>(null);
  const [entry, setEntry] = useState<"director" | "stage" | null>(null),
    key = `${props.projectID}/${props.canvasID}/${props.nodeID}`;
  return (
    <Dialog
      open={entry !== null}
      onOpenChange={(open) => setEntry(open ? "director" : null)}
    >
      {trigger ? (
        <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : (
        <DirectorCard
          key={key}
          {...props}
          onStage={(button) => {
            stageTrigger.current = button;
            setEntry("stage");
          }}
        />
      )}
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const trigger = stageTrigger.current;
          stageTrigger.current = null;
          if (!trigger?.isConnected || trigger.disabled) return;
          event.preventDefault();
          trigger.focus();
        }}
        data-canvas-no-zoom
        onMouseDown={(e) => e.stopPropagation()}
        className="top-0 left-0 block h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none p-0 sm:max-w-none"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (!escapeRef.current) return;
          event.preventDefault();
          // Number inputs consume Escape to discard their local draft.
          if (
            event.isComposing ||
            (event.target instanceof Element &&
              event.target.closest("input,textarea,[contenteditable=true]"))
          )
            return;
          escapeRef.current();
        }}
      >
        <DialogTitle className="sr-only">导演台</DialogTitle>

        <Workspace
          key={key}
          {...props}
          compact={false}
          startWithStaging={entry === "stage"}
          escapeRef={escapeRef}
          onClose={() => setEntry(null)}
        />
      </DialogContent>
    </Dialog>
  );
}
function DirectorCard({
  client,
  nodeID,
  projectID,
  onExpand,
  onStage,
}: CanvasDirectorProps & { onStage: (button: HTMLButtonElement) => void }) {
  const previewOnly = useCanvasPreviewOnly();
  const view = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const raw = view.document?.nodes.find((node) => node.id === nodeID)
    ?.serviceData?.config?.director;
  const parsed = useMemo(() => {
    try {
      const document = validateDirectorDocument(raw);
      return { scene: activeDirectorScene(document), document, error: "" };
    } catch (cause) {
      return {
        scene: null,
        error: cause instanceof Error ? cause.message : "场景无法读取",
      };
    }
  }, [raw]);
  const scene = parsed.scene;
  const lastCapture = scene?.shots
    .find((shot) => shot.id === scene.active_shot_id)
    ?.screenshots?.at(-1);
  const thumbnail = scene?.cover?.asset_id || lastCapture?.asset_id;
  const enter = (
    <Button size="sm" onClick={onExpand} disabled={!scene}>
      <Maximize2 data-icon="inline-start" />
      进入导演台
    </Button>
  );
  return (
    <section
      className="canvas-director director-card"
      aria-label="导演台节点"
      data-canvas-wheel-scroll
    >
      {thumbnail && !previewOnly ? (
        <div
          className="pointer-events-none relative min-h-0 flex-1 self-stretch overflow-hidden rounded-lg bg-muted"
          aria-label="导演台素材预览"
          role="img"
        >
          <ProjectMediaThumbnail
            projectID={projectID}
            id={thumbnail}
            kind={
              !scene?.cover?.asset_id && lastCapture?.kind === "video"
                ? "video"
                : "image"
            }
            fit="contain"
          />
        </div>
      ) : (
        <Camera className="director-card-icon" aria-hidden />
      )}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Typeset as="strong">3D导演台</Typeset>
        <Typeset>{scene?.mode === "dynamic" ? "动态预演" : "静态预演"}</Typeset>
      </div>
      <Typeset>
        {scene?.objects.length
          ? `${scene.objects.length} 个物体 · ${scene.cameras.length} 个机位 · ${scene.shots.length} 个镜头`
          : "搭建三维场景，自由调整机位与灯光"}
      </Typeset>
      {parsed.error && <FieldError>{parsed.error}</FieldError>}
      {/* The wrapper owns the gesture isolation so a disabled button, which
          carries pointer-events:none, cannot leak presses to the card. */}
      <span
        className="inline-flex flex-wrap justify-center gap-2"
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {!previewOnly && view.writable && !view.migration && (
          <Button
            variant="secondary"
            size="sm"
            aria-haspopup="dialog"
            disabled={!scene || !client.getDocumentEpoch()}
            onClick={(e) => onStage(e.currentTarget)}
          >
            <Sparkles data-icon="inline-start" />
            AI 搭景
          </Button>
        )}
        {onExpand ? enter : <DialogTrigger asChild>{enter}</DialogTrigger>}
      </span>
    </section>
  );
}
