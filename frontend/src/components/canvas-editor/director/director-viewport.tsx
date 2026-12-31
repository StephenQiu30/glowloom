"use client";
import { Typeset } from "@/components/ui/typeset";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { DirectorNodePoses } from "./director-workspaces.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import * as THREE from "three";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import type { RequestContext } from "@/lib/request";
import {
  DirectorScene,
  loadDirectorGLB,
  loadDirectorTexture,
  disposeDirectorObject,
  type DirectorTool,
} from "@/components/canvas/director/director-scene";
import type { DirectorModelInfo } from "./director-motion.ts";
import type {
  Director,
  DirectorSelection,
  DirectorTransform,
} from "./director-model.ts";
import { actorModelURL, DIRECTOR_ACTORS } from "./director-assets.ts";
import { attachBuiltinDirectorMotions } from "@/components/canvas/director/director-builtin-motion";
import { reshapeDirectorQuaterniusActor } from "./director-actor-body.ts";
import { directorBuiltinModel } from "./director-model-catalog.ts";
import { DirectorResources } from "./director-resources.ts";
import type { DirectorVideoExporter } from "./director-video-output.ts";
import type {
  DirectorViewLayout,
  PreviewPosition,
} from "./director-view-layout";
import {
  DirectorPreviewWindow,
  type PreviewUpdate,
} from "./director-preview-window";

type Props = {
  scene: Director;
  placement?: string | null;
  targetCameraID?: string | null;
  previewObjectID?: string | null;
  onTargetSelect?: (cameraID: string) => void;
  onTargetTransform?: (cameraID: string, target: number[]) => void;
  onPreviewChange?: (patch: PreviewUpdate) => void;
  views?: {
    previewPosition?: PreviewPosition;
    main: string;
    preview: string;
    visible: boolean;
    previewPercent: number;
    names?: boolean;
    paths?: boolean;
    height?: boolean;
    split?: boolean;
  };
  onPlace?: (position: number[]) => void;
  onGroundReady?: (
    ground: ((selection: DirectorSelection) => DirectorTransform | null) | null,
  ) => void;
  time: number;
  selected: DirectorSelection | null;
  tool: DirectorTool;
  writable: boolean;
  projectID: string;
  context: RequestContext;
  documentEpoch: string | null;
  compact: boolean;
  focus: number;
  onSelect: (v: DirectorSelection | null) => void;
  onGestureStart: () => void;
  onGestureCancel?: () => void;
  onTransform: (s: DirectorSelection, t: DirectorTransform) => void;
  onError: (message: string) => void;
  onModelInfo?: (info: DirectorModelInfo) => void;
  onViewReady?: (
    view: (() => { position: number[]; target: number[]; fov: number }) | null,
  ) => void;
  onVideoReady?: (exporter: DirectorVideoExporter | null) => void;
  onNodePosesReady?: (snapshot: (() => DirectorNodePoses) | null) => void;
  onPosesReady?: (
    snapshot: (() => Record<string, Record<string, DirectorTransform>>) | null,
  ) => void;
  onCaptureReady?: (capture: (() => Promise<Blob>) | null) => void;
};
export function DirectorViewport(props: Props) {
  const { context, documentEpoch, projectID, compact } = props;
  const [lostViewport, setLostViewport] = useState<string | null>(null);
  const [recoveryEpoch, setRecoveryEpoch] = useState(0);
  const viewportKey = JSON.stringify([
    projectID,
    context.key,
    documentEpoch,
    compact,
    recoveryEpoch,
  ]);
  const savedView = useRef<{
    projectID: string;
    context: RequestContext;
    view: ReturnType<DirectorScene["directorView"]>;
  } | null>(null);
  const [layout, setLayout] = useState<DirectorViewLayout>();
  const [facing, setFacing] = useState<number>();
  const host = useRef<HTMLDivElement>(null),
    runtime = useRef<DirectorScene | null>(null),
    latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  }, [props]);
  useLayoutEffect(() => {
    if (!host.current || !documentEpoch || !context.isCurrent()) return;
    let engine: DirectorScene;
    let disposed = false;
    const resources = new DirectorResources();
    try {
      engine = new DirectorScene(
        host.current,
        {
          onViewLayout: setLayout,
          onContextState: (lost) => {
            if (!disposed && context.isCurrent())
              setLostViewport(lost ? viewportKey : null);
          },
          onOrientation: (rotation) => {
            const { x, y, z } = new THREE.Vector3(0, 0, 1).applyQuaternion(
              rotation,
            );
            const axes = [z, -z, -x, x, y, -y];
            setFacing(axes.indexOf(Math.max(...axes)));
          },
          onTargetSelect: (id) => latest.current.onTargetSelect?.(id),
          onTargetTransform: (id, target) =>
            latest.current.onTargetTransform?.(id, target),
          onPlace: (position) => latest.current.onPlace?.(position),
          onSelect: (v) => latest.current.onSelect(v),
          onGestureStart: () => latest.current.onGestureStart(),
          onGestureCancel: () => latest.current.onGestureCancel?.(),
          onTransform: (s, t) => latest.current.onTransform(s, t),
          onError: (m) => latest.current.onError(m),
          onModelInfo: (info) => latest.current.onModelInfo?.(info),
          loadAsset: async (object, signal) => {
            if (object.builtin_model && !object.asset_id) {
              const preset = directorBuiltinModel(object.builtin_model);
              const loaded = await resources.load(
                preset.url,
                (lifetime) => loadDirectorGLB(preset.url, lifetime),
                signal,
              );
              const seen = new Set<THREE.Material>();
              loaded.traverse((node) => {
                if (!(node instanceof THREE.Mesh)) return;
                for (const material of Array.isArray(node.material)
                  ? node.material
                  : [node.material]) {
                  if (seen.has(material)) continue;
                  seen.add(material);
                  if (material instanceof THREE.MeshStandardMaterial)
                    material.color.multiply(new THREE.Color(object.color));
                  material.opacity *= object.opacity ?? 1;
                  material.transparent ||= material.opacity < 1;
                }
              });
              return loaded;
            }
            if (
              object.builtin_actor &&
              object.builtin_actor !== "mannequin" &&
              !object.asset_id
            ) {
              const model = await resources.load(
                actorModelURL(object.builtin_actor),
                (lifetime) =>
                  loadDirectorGLB(
                    actorModelURL(object.builtin_actor!),
                    lifetime,
                  ),
                signal,
              );
              try {
                reshapeDirectorQuaterniusActor(
                  model,
                  DIRECTOR_ACTORS.find(
                    (item) => item.id === object.builtin_actor,
                  )!.shape,
                  object.body_profile,
                );
                await attachBuiltinDirectorMotions(model, signal);
                model.traverse((child) => {
                  if (child instanceof THREE.Mesh) {
                    const materials = Array.isArray(child.material)
                      ? child.material
                      : [child.material];
                    materials.forEach((material) => material.dispose());
                    child.material = new THREE.MeshStandardMaterial({
                      color: object.color,
                      roughness: 0.7,
                      opacity: object.opacity ?? 1,
                      transparent: (object.opacity ?? 1) < 1,
                    });
                  }
                });
                return model;
              } catch (error) {
                disposeDirectorObject(model);
                throw error;
              }
            }
            if (!object.asset_id) throw new Error("缺少正式素材身份");
            const assetID = object.asset_id;
            const kind = object.kind === "billboard" ? "image" : "model";
            const loaded = await resources.load(
              `${object.kind}:${assetID}`,
              async (lifetime) => {
                const { asset, url } = await readProjectMediaPreview(
                  projectID,
                  assetID,
                  lifetime,
                  { expected: { kind } },
                );
                lifetime.throwIfAborted();
                if (kind === "model") return loadDirectorGLB(url, lifetime);
                const texture = await loadDirectorTexture(url, lifetime);
                texture.colorSpace = THREE.SRGBColorSpace;
                const aspect = (asset.width ?? 1) / (asset.height ?? 1);
                const mesh = new THREE.Mesh(
                  new THREE.PlaneGeometry(aspect * 2, 2),
                  new THREE.MeshStandardMaterial({
                    map: texture,
                    transparent: true,
                    side: THREE.DoubleSide,
                  }),
                );
                if (lifetime.aborted) {
                  disposeDirectorObject(mesh);
                  lifetime.throwIfAborted();
                }
                return mesh;
              },
              signal,
            );
            loaded.traverse((node) => {
              if (!(node instanceof THREE.Mesh)) return;
              for (const material of Array.isArray(node.material)
                ? node.material
                : [node.material]) {
                if (material instanceof THREE.MeshStandardMaterial)
                  material.color.multiply(new THREE.Color(object.color));
                material.opacity *= object.opacity ?? 1;
                material.transparent ||= material.opacity < 1;
              }
            });
            return loaded;
          },
        },
        compact,
      );
      runtime.current = engine;
      const previous = savedView.current;
      savedView.current = null;
      if (previous?.context === context && previous.projectID === projectID)
        engine.restoreDirectorView(previous.view);
      latest.current.onGroundReady?.((selection) =>
        engine.groundSelection(selection),
      );
      latest.current.onViewReady?.(() => engine.directorView());
      latest.current.onVideoReady?.((options, signal, progress) =>
        engine.exportVideo(options, signal, progress),
      );
      latest.current.onPosesReady?.(() => engine.snapshotPoses());
      latest.current.onNodePosesReady?.(() => engine.snapshotNodePoses());
      latest.current.onCaptureReady?.(() => engine.capture());
    } catch (error) {
      resources.dispose();
      latest.current.onError(
        error instanceof Error ? error.message : "当前浏览器无法建立3D视口",
      );
      return;
    }
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      context.signal.removeEventListener("abort", dispose);
      savedView.current = context.isCurrent()
        ? { projectID, context, view: engine.directorView() }
        : null;
      if (!context.isCurrent()) setLostViewport(null);
      runtime.current = null;
      latest.current.onGroundReady?.(null);
      latest.current.onCaptureReady?.(null);
      latest.current.onVideoReady?.(null);
      latest.current.onViewReady?.(null);
      latest.current.onPosesReady?.(null);
      latest.current.onNodePosesReady?.(null);
      engine.dispose();
      resources.dispose();
    };
    context.signal.addEventListener("abort", dispose, { once: true });
    if (!context.isCurrent()) dispose();
    return dispose;
  }, [context, projectID, compact, documentEpoch, viewportKey]);
  useLayoutEffect(() => {
    const view = props.views;
    if (view)
      runtime.current?.setViews(
        view.main,
        view.preview,
        view.visible,
        view.previewPercent,
        view,
      );
  }, [props.views, context, projectID, compact, documentEpoch, recoveryEpoch]);
  useEffect(() => {
    runtime.current?.setPlacement(props.placement ?? null);
  }, [
    props.placement,
    context,
    projectID,
    compact,
    documentEpoch,
    recoveryEpoch,
  ]);
  useEffect(() => {
    runtime.current?.setTargetCamera(props.targetCameraID ?? null);
    runtime.current?.setPreviewObject(props.previewObjectID ?? null);
    runtime.current?.update(
      props.scene,
      props.time,
      props.selected,
      props.tool,
      props.writable,
    );
  }, [
    props.scene,
    props.time,
    props.selected,
    props.tool,
    props.writable,
    props.targetCameraID,
    props.previewObjectID,
    context,
    projectID,
    compact,
    documentEpoch,
    recoveryEpoch,
  ]);
  useEffect(() => {
    if (props.focus) runtime.current?.focus(latest.current.selected);
  }, [props.focus]);
  return (
    <div
      className="director-viewport"
      data-canvas-shortcuts-ignore
      data-canvas-no-zoom
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div ref={host} className="absolute inset-0 isolate" />
      {!props.compact && (props.views?.main ?? "director") === "director" && (
        <div
          role="group"
          aria-label="视角指示器"
          className="absolute bottom-2 left-2 grid grid-cols-3 rounded-xl border bg-background/90 p-1"
        >
          {(
            [
              ["front", "前"],
              ["back", "后"],
              ["left", "左"],
              ["right", "右"],
              ["top", "顶"],
              ["bottom", "底"],
            ] as const
          ).map(([view, label], index) => (
            <Button
              aria-current={index === facing ? "true" : undefined}
              key={view}
              variant="ghost"
              size="icon-xs"
              className="text-xs aria-current:bg-muted"
              aria-label={`切换${label}视图`}
              onClick={() => runtime.current?.standardView(view)}
            >
              {label}
            </Button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="col-span-3 text-xs"
            aria-label="切换透视视图"
            onClick={() => runtime.current?.standardView("perspective")}
          >
            透视
          </Button>
        </div>
      )}

      {props.onPreviewChange &&
        props.views &&
        layout &&
        !props.views.split &&
        !props.compact &&
        (props.views.main === "director" || props.views.main === "plan") &&
        lostViewport !== viewportKey &&
        props.scene.cameras.length > 0 && (
          <DirectorPreviewWindow
            layout={layout}
            cameras={props.scene.cameras}
            views={props.views}
            onChange={props.onPreviewChange}
          />
        )}
      {lostViewport === viewportKey && (
        <Alert role="alert">
          <AlertDescription>
            <Typeset>三维视口暂时中断，场景数据已保留</Typeset>
            <Button
              onClick={() => {
                setRecoveryEpoch((value) => value + 1);
              }}
            >
              恢复视口
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
