"use client";
import {
  useMemo,
  useRef,
  type Ref,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
} from "react";
import { Camera, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  const [expanded, setExpanded] = useState(false),
    key = `${props.projectID}/${props.canvasID}/${props.nodeID}`;
  return (
    <Dialog open={expanded} onOpenChange={setExpanded}>
      {trigger ? (
        <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : (
        <DirectorCard key={key} {...props} />
      )}
      <DialogContent
        aria-describedby={undefined}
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
          escapeRef={escapeRef}
          onClose={() => setExpanded(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
function DirectorCard({ client, nodeID, onExpand }: CanvasDirectorProps) {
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
  const enter = (
    <Button size="sm" onClick={onExpand} disabled={!scene}>
      <Maximize2 />
      进入导演台
    </Button>
  );
  return (
    <section
      className="canvas-director director-card"
      aria-label="导演台节点"
      data-canvas-wheel-scroll
    >
      <Camera className="director-card-icon" aria-hidden />
      <strong>3D导演台</strong>
      <p>
        {scene?.objects.length
          ? `${scene.objects.length} 个物体 · ${scene.cameras.length} 个机位 · ${scene.shots.length} 个镜头`
          : "搭建三维场景，自由调整机位与灯光"}
      </p>
      <p>{scene?.mode === "dynamic" ? "动态预演" : "静态预演"}</p>
      {parsed.error && <FieldError>{parsed.error}</FieldError>}
      {/* The wrapper owns the gesture isolation so a disabled button, which
          carries pointer-events:none, cannot leak presses to the card. */}
      <span
        className="inline-flex"
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {onExpand ? enter : <DialogTrigger asChild>{enter}</DialogTrigger>}
      </span>
    </section>
  );
}
