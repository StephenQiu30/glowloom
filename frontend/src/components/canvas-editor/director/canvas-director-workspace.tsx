"use client";
import { Typeset } from "@/components/ui/typeset";
import { useCanvasPreviewOnly } from "../lib/canvas-media-context.ts";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { FieldError } from "@/components/ui/field";
import { Toolbar } from "@/components/ui/toolbar";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { getRequestContext } from "@/lib/request";
import {
  useCallback,
  useImperativeHandle,
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import {
  CircleHelp,
  Sparkles,
  Camera,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  Move,
  RotateCw,
  Scaling,
  MousePointer2,
  Plus,
  Trash2,
  Play,
  Pause,
  X,
  Maximize2,
  Focus,
  Save,
  Undo2,
  Redo2,
  Download,
  FolderOpen,
  Crosshair,
  Columns2,
  ArrowDownToLine,
  SlidersHorizontal,
  Settings2,
  PanelLeft,
  PanelRight,
  PanelBottom,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Slider } from "@/components/ui/slider";
import { TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import {
  SelectGroup,
  Select,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/components/ui/dialog";

import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  DIRECTOR_COLORS,
  directorEntity,
  directorFingerprint,
  directorRatioOptions,
  directorTransform,
  editDirector,
  type Director,
  type DirectorEdit,
  type DirectorSelection,
  type DirectorTransform,
  type DirectorObject,
} from "./director-model.ts";
import {
  activeDirectorScene,
  validateDirectorDocument,
  replaceDirectorScene,
  switchDirectorWorkspace,
  type DirectorMode,
  type DirectorPoses,
  type DirectorNodePoses,
} from "./director-workspaces.ts";
import {
  sampleDirectorTransform,
  sampleDirectorCamera,
  keyDirectorCamera,
} from "./director-animation.ts";
import {
  applyDirectorEnvironment,
  DIRECTOR_ENVIRONMENTS,
} from "./director-environment.ts";
import {
  directorHelpSeen,
  loadDirectorPreview,
  storeDirectorPreview,
  markDirectorHelpSeen,
} from "./director-view-preferences.ts";
import { useIsMobile } from "@/hooks/use-mobile";
import { getMediaPreview } from "@/api/media";
import { DirectorAssetLibrary } from "./director-asset-library.tsx";
import type { DirectorAssetObjectKind } from "./director-project-assets.tsx";
import { saveAs } from "file-saver";
import {
  useDirectorRecovery,
  confirmDirectorSave,
  parseDirectorRecoveryFile,
} from "@/components/canvas/director/director-recovery";
import {
  directorLightAngles,
  directorLightRotation,
} from "./director-light-angles.ts";
import { DirectorBodyEditor } from "./director-body-editor.tsx";
import { DirectorImportDialog } from "./director-import-dialog.tsx";
import type { DirectorTool } from "@/components/canvas/director/director-scene";
import { DirectorCapture, DirectorGallery } from "./director-capture.tsx";
import {
  DIRECTOR_CAMERA_PRESETS,
  directorCameraPreset,
} from "./director-cameras.ts";
import { DirectorTimeline } from "./director-timeline.tsx";
import { DirectorHistory } from "./director-history.ts";
import { DirectorVideoDialog } from "./director-video-dialog.tsx";
import type { DirectorVideoExporter } from "./director-video-output.ts";
import { DirectorPathEditor } from "./director-path-editor.tsx";
import {
  DirectorMotionLibrary,
  type DirectorMotionPreview,
} from "./director-motion-library.tsx";
import { DirectorPoseEditor } from "./director-pose-editor.tsx";
import { DirectorMotionEditor } from "./director-motion-editor.tsx";
import type { DirectorModelInfo } from "./director-motion.ts";
import { directorPreviewPercent } from "./director-view-layout.ts";
import { DirectorViewport } from "./director-viewport.tsx";
import { createDirectorActor, createDirectorModel } from "./director-assets.ts";
import {
  CanvasDirectorCard,
  type CanvasDirectorProps as Props,
} from "./canvas-director-card.tsx";
import { LoadingState } from "@/components/layout/loading-state";
const DirectorStageDialog = dynamic(
  () => import("./director-stage-dialog").then((m) => m.DirectorStageDialog),
  {
    loading: () => (
      <LoadingState className="p-4">正在打开 AI 搭景…</LoadingState>
    ),
  },
);
const ProjectAssetDialog = dynamic(
  () =>
    import("@/components/media/project-asset-dialog").then(
      (m) => m.ProjectAssetDialog,
    ),
  {
    loading: () => <LoadingState className="p-4">正在打开素材库…</LoadingState>,
  },
);
type DirectorPlacementScope = {
  epoch: string | null;
  mode: DirectorMode;
  projectID: string;
};
type ProjectAssetScope = DirectorPlacementScope & {
  kind: "model" | "image";
  objectKind: DirectorAssetObjectKind;
};
function NumberField({
  label,
  value,
  min,
  max,
  step = 0.1,
  onChange,
  disabled = false,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState("");
  const display = Number(value.toFixed(4));
  const commit = useRef<{ initial: number; apply: (v: number) => void } | null>(
    null,
  );
  return (
    <Label className="director-field">
      {label}
      <Input
        aria-label={label}
        type="number"
        step={step}
        min={min}
        max={max}
        value={editing ? draft : display}
        disabled={disabled}
        onFocus={() => {
          commit.current = { initial: display, apply: onChange };
          setDraft(String(display));
          setEditing(true);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const value = Number(draft);
          if (
            commit.current &&
            draft.trim() &&
            Number.isFinite(value) &&
            value !== commit.current.initial
          )
            commit.current.apply(value);
          commit.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            commit.current = null;
            e.currentTarget.blur();
          }
        }}
      />
    </Label>
  );
}
function Choice({
  label,
  value,
  items,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  items: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Label className="director-field">
      {label}
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          data-canvas-no-zoom
          onMouseDown={(e) => e.stopPropagation()}
        >
          <SelectGroup>
            {items.map(([v, title]) => (
              <SelectItem key={v} value={v}>
                {title}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Label>
  );
}
export function CanvasDirectorWorkspace(props: Props) {
  const key = `${props.projectID}/${props.canvasID}/${props.nodeID}`;
  return props.compact ? (
    <CanvasDirectorCard key={key} {...props} Workspace={DirectorWorkspace} />
  ) : (
    <DirectorWorkspace key={key} {...props} />
  );
}
function DirectorWorkspace({
  client,
  nodeID,
  canvasID,
  projectID,
  compact = false,
  startWithStaging = false,
  onExpand,
  onClose,
  returnLabel = "返回画布",
  escapeRef,
}: Props) {
  const [assetContext] = useState(getRequestContext);
  const view = useSyncExternalStore(
      client.subscribe,
      client.getSnapshot,
      client.getSnapshot,
    ),
    raw = view.document?.nodes.find((n) => n.id === nodeID)?.serviceData?.config
      ?.director;
  const parsed = useMemo(() => {
    try {
      const document = validateDirectorDocument(raw);
      return { scene: activeDirectorScene(document), document, error: "" };
    } catch (error) {
      return {
        scene: null,
        error: error instanceof Error ? error.message : "导演场景无法读取",
      };
    }
  }, [raw]);
  const mobile = useIsMobile();
  const [assetsExpanded, setAssetsExpanded] = useState<boolean | null>(null);
  const [propertiesExpanded, setPropertiesExpanded] = useState<boolean | null>(
    null,
  );
  const showProperties = propertiesExpanded ?? !mobile;
  const showAssets = (assetsExpanded ?? !mobile) && !(mobile && showProperties);
  const [history] = useState(() => new DirectorHistory());
  const [historyVersion, setHistoryVersion] = useState(0);
  void historyVersion;
  const [exportBusy, setExportBusy] = useState(false);
  const [videoExporter, setVideoExporter] =
    useState<DirectorVideoExporter | null>(null);
  const previewOnly = useCanvasPreviewOnly();
  const recovery = useDirectorRecovery(client, canvasID, nodeID);
  const { retained, setRetained, discard, ready } = recovery;
  // A late acknowledgement can arrive after a timeout or on the next visit.
  // Only retire a matching backup after the live node and the server agree.
  useEffect(() => {
    if (
      !ready ||
      !retained ||
      !raw ||
      !view.connected ||
      !view.writable ||
      view.dirty ||
      !view.dto ||
      view.migration ||
      previewOnly
    )
      return;
    const committed = view.dto.nodes?.find((n) => n.id === nodeID)?.config
      ?.director;
    const expected = directorFingerprint(retained);
    if (
      !committed ||
      directorFingerprint(committed) !== expected ||
      directorFingerprint(raw) !== expected
    )
      return;
    const request = new AbortController();
    void confirmDirectorSave(
      client,
      nodeID,
      client.getDocumentEpoch(),
      retained,
      request.signal,
    )
      .then(() => {
        if (!request.signal.aborted) return discard();
      })
      .catch(() => {
        /* A changed or unconfirmed backup stays available for manual recovery. */
      });
    return () => request.abort();
  }, [
    client,
    nodeID,
    ready,
    retained,
    raw,
    view.connected,
    view.writable,
    view.dirty,
    view.dto,
    view.migration,
    previewOnly,
    discard,
  ]);
  const [recoverConfirm, setRecoverConfirm] = useState(false);
  const [exitConfirm, setExitConfirm] = useState(false);
  const saveGeneration = useRef(0);
  useEffect(
    () => () => {
      saveGeneration.current++;
    },
    [client],
  );
  useEffect(() => {
    if (!retained && !view.dirty) return;
    const preventLoss = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [retained, view.dirty]);
  if (previewOnly && exportBusy) setExportBusy(false);
  const scene = parsed.scene,
    readOnly = previewOnly || !view.writable || view.migration || exportBusy;
  const [error, setError] = useState(""),
    [selected, setSelected] = useState<DirectorSelection | null>(null),
    [targetCameraID, setTargetCameraID] = useState<string | null>(null),
    [tool, setTool] = useState<DirectorTool>("translate"),
    [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    [loop, setLoop] = useState(true),
    [focus, setFocus] = useState(0),
    [tab, setTab] = useState("actors"),
    [picker, setPicker] = useState<{
      id: string;
      client: CanvasYjsLiveSession;
      scope: ProjectAssetScope;
      controller: AbortController;
    } | null>(null);
  if (picker && picker.client !== client) setPicker(null);
  const pendingProjectSelection = useRef<AbortController | null>(null);
  const restoreFile = useRef<HTMLInputElement>(null);
  const projectPickerTrigger = useRef<HTMLButtonElement>(null);
  function retireProjectSelection() {
    pendingProjectSelection.current?.abort();
  }
  const [modelInfo, setModelInfo] = useState<Record<string, DirectorModelInfo>>(
    {},
  );
  const [capture, setCapture] = useState<(() => Promise<Blob>) | null>(null);
  const [placement, setPlacement] = useState<{
    object: DirectorObject;
    document: API.DirectorConfig;
    epoch: string | null;
    scene: Director;
    projectID: string;
    remaining?: DirectorObject[];
  } | null>(null);
  function cancelPlacement() {
    retireProjectSelection();
    setPlacement(null);
  }
  const placedObjectIDs = useRef(new Set<string>());
  const [path, setPath] = useState<{
    scene: Director;
    selection: DirectorSelection;
    document: API.DirectorConfig;
    epoch: string | null;
  } | null>(null);
  const [previewScene, setPreviewScene] = useState<Director | null>(null);
  const [motionPreview, setMotionPreview] =
    useState<DirectorMotionPreview>(null);
  useLayoutEffect(() => {
    if (readOnly || motionPreview) pendingProjectSelection.current?.abort();
  }, [readOnly, motionPreview]);
  useLayoutEffect(
    () => () => {
      const pending = pendingProjectSelection.current;
      pendingProjectSelection.current = null;
      pending?.abort();
    },
    [client],
  );
  const [assetRefresh, setAssetRefresh] = useState(0);
  const previewObject = motionPreview?.object;
  const motionPreviewScene = useMemo(
    () =>
      scene && previewObject
        ? {
            ...scene,
            objects: scene.objects.map((object) =>
              object.id === previewObject.id ? previewObject : object,
            ),
          }
        : scene,
    [scene, previewObject],
  );
  const [timelineOpen, setTimelineOpen] = useState(true);
  const [views, setViews] = useState(() => ({
    main: "director",
    preview: "active",
    ...loadDirectorPreview(),
    names: true,
    paths: true,
    height: false,
    split: false,
  }));
  const { previewPosition, previewPercent, visible } = views;
  const persistPreview = useEffectEvent(() =>
    storeDirectorPreview({ previewPosition, previewPercent, visible }),
  );
  useEffect(() => {
    if (compact) return;
    const flush = () => persistPreview();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [compact]);
  useEffect(() => {
    if (compact) return;
    const timer = window.setTimeout(() => persistPreview(), 200);
    return () => window.clearTimeout(timer);
  }, [compact, previewPosition, previewPercent, visible]);
  const documentEpoch = client.getDocumentEpoch();
  function stageSnapshot() {
    if (!scene || readOnly || !raw || !documentEpoch) return null;
    return {
      scope: {
        projectID,
        epoch: documentEpoch,
        mode: scene.mode ?? "static",
      } satisfies DirectorPlacementScope,
      scene,
      owner: client,
      fingerprint: directorFingerprint(raw),
    };
  }
  const [staging, setStaging] = useState(() =>
    startWithStaging ? stageSnapshot() : null,
  );
  const [help, setHelp] = useState(false);
  useEffect(() => {
    if (compact || startWithStaging || directorHelpSeen()) return;
    const timer = window.setTimeout(() => setHelp(true), 0);
    return () => window.clearTimeout(timer);
  }, [compact, startWithStaging]);
  function closeHelp() {
    setHelp(false);
    markDirectorHelpSeen();
  }
  const [assetSearch, setAssetSearch] = useState("");
  const [canvasBackground, setCanvasBackground] = useState<{
    kind: "billboard" | "panorama";
    epoch: string | null;
    mode: DirectorMode;
    projectID: string;
  } | null>(null);
  const backgroundRequest = useRef<AbortController | null>(null);
  const [previewOwner, setPreviewOwner] = useState({
    client,
    epoch: documentEpoch,
    generation: 0,
  });
  if (previewOwner.client !== client || previewOwner.epoch !== documentEpoch) {
    setPreviewOwner({
      client,
      epoch: documentEpoch,
      generation: previewOwner.generation + 1,
    });
    setPlacement(null);
    setPath(null);
    setPreviewScene(null);
    setMotionPreview(null);
    setModelInfo({});
    setPlaying(false);
  }
  const committedPreviewOwner = useRef<typeof previewOwner | null>(null);
  useLayoutEffect(() => {
    committedPreviewOwner.current = previewOwner;
    return () => {
      committedPreviewOwner.current = null;
    };
  }, [previewOwner]);
  function canPublishPreview() {
    return (
      committedPreviewOwner.current === previewOwner &&
      assetContext.isCurrent() &&
      documentEpoch === client.getDocumentEpoch()
    );
  }
  const cancelBackgroundRequest = useCallback(() => {
    backgroundRequest.current?.abort();
    backgroundRequest.current = null;
  }, []);
  useEffect(
    () => cancelBackgroundRequest,
    [
      cancelBackgroundRequest,
      canvasBackground,
      client,
      nodeID,
      projectID,
      documentEpoch,
      scene?.mode,
      readOnly,
    ],
  );
  function closeCanvasBackground() {
    cancelBackgroundRequest();
    setCanvasBackground(null);
  }
  const [localImport, setLocalImport] = useState<{
    epoch: string | null;
    mode: DirectorMode;
    kind: "actor" | "model";
    objectID: string;
    projectID: string;
  } | null>(null);
  const [switchMode, setSwitchMode] = useState<DirectorMode | null>(null);
  const directorView = useRef<
    (() => { position: number[]; target: number[]; fov: number }) | null
  >(null);
  const groundSelection = useRef<
    ((selection: DirectorSelection) => DirectorTransform | null) | null
  >(null);
  const poses = useRef<(() => DirectorPoses) | null>(null);
  const nodePoses = useRef<(() => DirectorNodePoses) | null>(null);
  const gesture = useRef<{
    scene: Director;
    document: API.DirectorConfig;
    epoch: string | null;
  } | null>(null);
  const placementScene = useMemo(
    () =>
      placement
        ? {
            ...placement.scene,
            objects: [...placement.scene.objects, placement.object],
          }
        : null,
    [placement],
  );
  const shot = scene?.shots.find((s) => s.id === scene.active_shot_id),
    playbackShot =
      previewScene?.shots.find((s) => s.id === previewScene.active_shot_id) ??
      shot,
    duration = playbackShot?.duration ?? 20,
    fps = playbackShot?.fps ?? 30,
    currentTime = Math.min(time, duration);
  const previewCamera = scene?.cameras.find((c) => c.id === views.preview);
  const previewID = previewCamera?.id ?? "active";
  const cameraID =
    previewCamera?.id ?? playbackShot?.camera_id ?? scene?.cameras[0]?.id;
  // View controls are local. A placement needs an editable ground plane.
  const main =
    views.main === "camera"
      ? placement
        ? "director"
        : (cameraID ?? "director")
      : views.main;
  const cameraMode = main !== "director" && main !== "plan";
  const viewportViews = useMemo(
    () => ({
      ...views,
      main,
      preview: previewID,
      visible: !cameraMode && views.visible,
      split: !cameraMode && views.split,
    }),
    [views, cameraMode, main, previewID],
  );
  const playhead = useRef(0);
  useEffect(() => {
    playhead.current = time;
  }, [time]);
  useEffect(() => {
    if (!playing || scene?.mode !== "dynamic") return;
    let frame = 0,
      previous = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - previous) / 1000;
      if (elapsed >= 1 / fps) {
        previous = now;
        const next = playhead.current + elapsed;
        playhead.current =
          next >= duration ? (loop ? next % duration : duration) : next;
        setTime(playhead.current);
        if (next >= duration && !loop) {
          setPlaying(false);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, scene?.mode, duration, fps, loop]);
  const onError = useCallback((message: string) => {
    setError(message);
    setPlaying(false);
  }, []);
  function saveDocument(
    next: API.DirectorConfig,
    baseline = raw,
    epoch = client.getDocumentEpoch(),
    record = true,
  ) {
    if (!baseline) return;
    const generation = ++saveGeneration.current;
    const restoresRetained =
      retained && directorFingerprint(next) === directorFingerprint(retained);
    try {
      client.director.change(nodeID, next, baseline, epoch);
      if (record && epoch)
        history.record(
          validateDirectorDocument(baseline),
          validateDirectorDocument(next),
          epoch,
        );
      setHistoryVersion((v) => v + 1);
      void confirmDirectorSave(client, nodeID, epoch, next)
        .then(async () => {
          if (saveGeneration.current !== generation) return;
          if (restoresRetained) await recovery.discard();
          setError("");
        })
        .catch((cause) => {
          if (saveGeneration.current !== generation) return;
          recovery.retain(next, baseline, epoch);
          setError(cause instanceof Error ? cause.message : "场景保存未确认");
        });
      setError("");
      return true;
    } catch (cause) {
      recovery.retain(next, baseline, epoch);
      setError(cause instanceof Error ? cause.message : "场景未保存");
      return false;
    }
  }
  function save(
    next: Director,
    baseline = raw,
    epoch = client.getDocumentEpoch(),
  ) {
    if (!baseline) return;
    try {
      return saveDocument(
        replaceDirectorScene(validateDirectorDocument(baseline), next),
        baseline,
        epoch,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "场景无效");
      return false;
    }
  }
  function importBaseline(scope: DirectorPlacementScope) {
    const current = client.getSnapshot();
    const config = current.document?.nodes.find((node) => node.id === nodeID)
      ?.serviceData?.config?.director;
    if (
      !scope.epoch ||
      scope.epoch !== client.getDocumentEpoch() ||
      scope.projectID !== projectID ||
      readOnly ||
      !current.writable ||
      current.migration ||
      !config ||
      validateDirectorDocument(config).mode !== scope.mode
    )
      throw new Error("画布版本、工作区或权限已变化，请重新选择素材");
    return config;
  }
  function applyHistory(action: "undo" | "redo") {
    if (!raw || readOnly) return;
    try {
      const epoch = client.getDocumentEpoch();
      if (!epoch) throw new Error("画布当前不可编辑");
      const change = history.prepare(
        validateDirectorDocument(raw),
        epoch,
        action,
      );
      if (saveDocument(change.next, raw, epoch, false)) {
        change.accept();
        setSelected(null);
        setPlaying(false);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "历史操作失败");
    }
  }
  function changeMode(synchronize: boolean) {
    if (!parsed.document || !switchMode || readOnly) return;
    try {
      const next = switchDirectorWorkspace(
        parsed.document,
        switchMode,
        synchronize,
        currentTime,
        undefined,
        synchronize && switchMode === "static"
          ? nodePoses.current?.()
          : undefined,
      );
      if (saveDocument(next)) {
        setSwitchMode(null);
        setPlacement(null);
        setSelected(null);
        setTime(0);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "工作区切换失败");
    }
  }
  function edit(action: DirectorEdit) {
    if (!scene || readOnly) return;
    try {
      save(editDirector(scene, action));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    }
  }
  function requestExit() {
    if (scene && (retained || view.dirty)) setExitConfirm(true);
    else onClose?.();
  }
  useImperativeHandle(escapeRef, () => () => {
    if (placement) cancelPlacement();
    else requestExit();
  });
  if (!scene)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <FieldError>{parsed.error}</FieldError>
        {onClose && (
          <Button variant="outline" onClick={requestExit}>
            {returnLabel}
          </Button>
        )}
      </div>
    );
  const entity = directorEntity(scene, selected),
    camera =
      selected?.kind === "camera"
        ? scene.cameras.find((c) => c.id === selected.id)
        : null,
    light =
      selected?.kind === "light"
        ? scene.lights.find((l) => l.id === selected.id)
        : null,
    object =
      selected?.kind === "object"
        ? scene.objects.find((o) => o.id === selected.id)
        : null;
  const cameraView =
    camera && scene.mode === "dynamic"
      ? sampleDirectorCamera(camera, currentTime)
      : camera;
  function cameraOptics(patch: {
    fov?: number;
    target?: number[];
    roll?: number;
  }) {
    if (!camera || !selected || !scene) return;
    edit({
      type: "entity",
      selection: selected,
      patch:
        scene.mode === "dynamic"
          ? keyDirectorCamera(
              camera,
              Math.round(currentTime * fps) / fps,
              patch,
            )
          : patch,
    });
  }
  const animated = object ?? camera,
    locked = readOnly || !!entity?.locked || !!motionPreview;
  const evaluated =
    animated && scene.mode === "dynamic"
      ? sampleDirectorTransform(
          animated.transform,
          animated.keyframes,
          currentTime,
        )
      : entity?.transform;
  function transform(
    value: DirectorTransform,
    selection = selected,
    baseline = scene,
    epoch = client.getDocumentEpoch(),
    baselineDocument = raw,
    channel: "position" | "rotation" | "scale" = tool === "rotate"
      ? "rotation"
      : tool === "scale"
        ? "scale"
        : "position",
  ) {
    if (!selection || !baseline) return;
    try {
      let next = editDirector(
        baseline,
        baseline.mode === "dynamic" && selection.kind !== "light"
          ? {
              type: "keyframe",
              channel,
              selection,
              time: Math.round(currentTime * fps) / fps,
              transform: value,
            }
          : {
              type: "entity",
              selection,
              patch: {
                transform: value,
                ...(selection.kind === "camera" && tool === "rotate"
                  ? { look_at_mode: "rotation" }
                  : {}),
              },
            },
      );
      if (
        selection.kind === "camera" &&
        tool === "rotate" &&
        baseline.mode === "dynamic"
      )
        next = editDirector(next, {
          type: "entity",
          selection,
          patch: { look_at_mode: "rotation" },
        });
      save(next, baselineDocument, epoch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "变换无效");
    }
  }
  const select = (value: DirectorSelection | null) => {
    setSelected(value);
    if (mobile && value) {
      setPropertiesExpanded(true);
      setAssetsExpanded(false);
    }
    setMotionPreview(null);
    setTargetCameraID(null);
    setPlaying(false);
  };
  const stagePresetPlacement = (object: DirectorObject) => {
    if (!raw) return;
    retireProjectSelection();
    setPlacement({
      object,
      document: raw,
      epoch: client.getDocumentEpoch(),
      scene,
      projectID,
    });
    setPlaying(false);
  };
  const create = (action: DirectorEdit) => {
    try {
      const next = editDirector(scene, action);
      if (action.type === "add-object" && raw) {
        stagePresetPlacement(next.objects.at(-1)!);
        return;
      }
      save(next);
      if (action.type === "add-object")
        select({ kind: "object", id: next.objects.at(-1)!.id });
      if (action.type === "add-camera")
        select({ kind: "camera", id: next.cameras.at(-1)!.id });
      if (action.type === "add-light")
        select({ kind: "light", id: next.lights.at(-1)!.id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "添加失败");
    }
  };
  function placeProjectAssets(
    assets: API.AssetSummary[],
    scope: ProjectAssetScope,
  ) {
    const baseline = importBaseline(scope);
    const next = activeDirectorScene(validateDirectorDocument(baseline));
    if (!assets.length) throw new Error("请选择素材");
    if (scope.objectKind === "panorama" && assets.length !== 1)
      throw new Error("请选择一张全景图片");
    for (const asset of assets) {
      if (
        asset.project_id !== scope.projectID ||
        asset.kind !== scope.kind ||
        !asset.id
      )
        throw new Error("素材归属或类型不匹配");
    }
    if (scope.objectKind === "panorama") {
      next.panorama = {
        asset_id: assets[0].id,
        name: assets[0].file_name,
        rotation: 0,
      };
      if (!save(next, baseline, scope.epoch))
        throw new Error("全景背景未保存，请重试");
    } else {
      const kind = scope.objectKind;
      const objects: DirectorObject[] = assets.map((asset) => ({
        id: crypto.randomUUID(),
        name: asset.file_name?.slice(0, 128) || "素材",
        kind,
        asset_id: asset.id,
        transform: directorTransform(),
        color: DIRECTOR_COLORS.white,
        visible: true,
        cast_shadow: true,
        receive_shadow: true,
        keyframes: [],
      }));
      setPlacement({
        object: objects[0],
        remaining: objects.slice(1),
        scene: next,
        document: baseline,
        epoch: scope.epoch,
        projectID: scope.projectID,
      });
      setPlaying(false);
    }
  }
  function projectAssetScope(
    kind: "model" | "image",
    objectKind: DirectorAssetObjectKind,
  ): ProjectAssetScope {
    return {
      kind,
      objectKind,
      epoch: client.getDocumentEpoch(),
      mode: scene?.mode ?? "static",
      projectID,
    };
  }
  function ownProjectSelection(
    scope: ProjectAssetScope,
    controller: AbortController,
    onRetire?: () => void,
  ) {
    assetContext.signal.throwIfAborted();
    let baseline = importBaseline(scope);
    retireProjectSelection();
    pendingProjectSelection.current = controller;
    const retire = () => controller.abort();
    const unsubscribe = client.subscribe(() => {
      const current = client.getSnapshot();
      if (
        client.getDocumentEpoch() !== scope.epoch ||
        !current.writable ||
        current.migration
      ) {
        retire();
        return;
      }
      const config = current.document?.nodes.find((node) => node.id === nodeID)
        ?.serviceData?.config?.director;
      if (config === baseline) return;
      try {
        baseline = importBaseline(scope);
      } catch {
        retire();
      }
    });
    assetContext.signal.addEventListener("abort", retire, { once: true });
    controller.signal.addEventListener(
      "abort",
      () => {
        unsubscribe();
        assetContext.signal.removeEventListener("abort", retire);
        if (pendingProjectSelection.current === controller) {
          pendingProjectSelection.current = null;
          onRetire?.();
        }
      },
      { once: true },
    );
  }
  function beginProjectSelection(
    kind: "model" | "image",
    objectKind: DirectorAssetObjectKind,
    controller: AbortController,
  ) {
    const scope = projectAssetScope(kind, objectKind);
    ownProjectSelection(scope, controller);
    return (asset: API.AssetSummary) => {
      controller.signal.throwIfAborted();
      placeProjectAssets([asset], scope);
    };
  }
  function openProjectPicker(
    kind: "model" | "image",
    objectKind: DirectorAssetObjectKind,
  ) {
    const scope = projectAssetScope(kind, objectKind);
    const controller = new AbortController();
    try {
      ownProjectSelection(scope, controller, () => {
        setPicker((current) =>
          current?.controller === controller ? null : current,
        );
      });
      setPicker({ id: crypto.randomUUID(), client, scope, controller });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "素材库无法打开");
    }
  }
  const cameraPicker = (
    <Choice
      label={cameraMode ? "查看机位" : "实时预览"}
      value={previewID}
      items={[
        ["active", "当前镜头"],
        ...scene.cameras.map((camera): [string, string] => [
          camera.id,
          camera.name,
        ]),
      ]}
      onChange={(preview) => setViews({ ...views, preview })}
    />
  );
  return (
    <section
      className={`canvas-director ${compact ? "director-compact" : ""}`}
      aria-label="导演台工作区"
      onKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          (event.target as HTMLElement).closest(
            "input,textarea,button,[contenteditable=true],[role=slider],[role=combobox],[role=menu]",
          )
        )
          return;
        if (event.key === "Escape" && placement && !event.defaultPrevented) {
          cancelPlacement();
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (cameraMode) return;
        if (
          event.key.toLowerCase() === "g" &&
          selected &&
          !locked &&
          evaluated
        ) {
          const grounded = groundSelection.current?.(selected);
          if (grounded) transform(grounded);
          event.preventDefault();
          return;
        }
        const modes = {
          "0": "select",
          "1": "translate",
          "2": "rotate",
          "3": "scale",
        } as const;
        if (event.key in modes) {
          setTool(modes[event.key as keyof typeof modes]);
          event.preventDefault();
        }
      }}
      data-canvas-shortcuts-ignore
      data-canvas-no-zoom
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <header className="director-header flex shrink-0 flex-wrap items-center gap-1 border-b bg-muted px-2 py-1.5 whitespace-nowrap lg:gap-3 lg:px-4">
        <Typeset as="span" className="font-medium">
          3D导演台
        </Typeset>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="导演视角操作说明"
          onClick={() => setHelp(true)}
        >
          <CircleHelp />
        </Button>
        <Typeset
          as="span"
          variant="caption"
          role="status"
          className="max-sm:sr-only"
        >
          {retained ? "编辑未保存" : view.phase}
        </Typeset>
        {!compact && (
          <Tabs
            value={scene.mode ?? "static"}
            onValueChange={(mode) => {
              setPlaying(false);
              if (mode !== scene.mode) setSwitchMode(mode as DirectorMode);
            }}
          >
            <TabsList>
              <TabsTrigger value="static" disabled={readOnly}>
                静态预演
              </TabsTrigger>
              <TabsTrigger value="dynamic" disabled={readOnly}>
                动态预演
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        <Toolbar
          aria-label="导演台操作"
          className="ml-auto flex-wrap justify-end gap-1 max-sm:order-last max-sm:basis-full max-sm:justify-between"
        >
          {scene.mode === "static" && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="撤销"
                disabled={readOnly || !history.available("static", "undo")}
                onClick={() => applyHistory("undo")}
              >
                <Undo2 />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="重做"
                disabled={readOnly || !history.available("static", "redo")}
                onClick={() => applyHistory("redo")}
              >
                <Redo2 />
              </Button>
            </>
          )}
          {!compact && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={showAssets ? "收起资产面板" : "展开资产面板"}
                aria-expanded={showAssets}
                onClick={() => {
                  setAssetsExpanded(!showAssets);
                  if (mobile && !showAssets) setPropertiesExpanded(false);
                }}
              >
                <PanelLeft />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={showProperties ? "收起属性面板" : "展开属性面板"}
                aria-expanded={showProperties}
                onClick={() => {
                  setPropertiesExpanded(!showProperties);
                  if (mobile && !showProperties) setAssetsExpanded(false);
                }}
              >
                <PanelRight />
              </Button>
            </>
          )}
          {!compact && (
            <>
              {!previewOnly && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={
                    readOnly ||
                    !raw ||
                    !documentEpoch ||
                    !!motionPreview ||
                    !!previewScene ||
                    !!path ||
                    !!placement
                  }
                  onClick={() => {
                    setPlaying(false);
                    setStaging(stageSnapshot());
                  }}
                >
                  <Sparkles data-icon="inline-start" />
                  AI 搭景
                </Button>
              )}
              <DirectorCapture
                onCommit={saveDocument}
                client={client}
                nodeID={nodeID}
                projectID={projectID}
                scene={scene}
                capture={capture}
                disabled={
                  readOnly ||
                  !!motionPreview ||
                  !!previewScene ||
                  !!path ||
                  !!placement
                }
                onPause={() => setPlaying(false)}
                onError={onError}
              />
              {!previewOnly && (
                <DirectorVideoDialog
                  onCommit={saveDocument}
                  client={client}
                  nodeID={nodeID}
                  projectID={projectID}
                  scene={scene}
                  exporter={videoExporter}
                  disabled={
                    readOnly ||
                    !!motionPreview ||
                    !!previewScene ||
                    !!path ||
                    !!placement
                  }
                  onBusy={(busy) => {
                    setExportBusy(busy);
                    if (busy) setPlaying(false);
                  }}
                />
              )}
              <DirectorGallery
                client={client}
                nodeID={nodeID}
                scene={scene}
                projectID={projectID}
                context={assetContext}
                disabled={readOnly}
                onChange={save}
              />
            </>
          )}

          {!compact && (
            <>
              <Button
                variant="ghost"
                size="sm"
                title="恢复文件"
                disabled={readOnly}
                onClick={() => restoreFile.current?.click()}
              >
                <FolderOpen />
                <span className="max-lg:sr-only">恢复文件</span>
              </Button>
              <Input
                ref={restoreFile}
                aria-label="恢复文件"
                className="hidden"
                type="file"
                accept="application/json,.json"
                disabled={readOnly}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  void file
                    .text()
                    .then((text) => {
                      setRetained(
                        parseDirectorRecoveryFile(text, canvasID, nodeID),
                      );
                      setRecoverConfirm(true);
                    })
                    .catch((cause) =>
                      setError(
                        cause instanceof Error ? cause.message : "恢复文件无效",
                      ),
                    );
                }}
              />
            </>
          )}
          {!compact && (
            <Button
              variant="ghost"
              size="sm"
              title="保存"
              disabled={readOnly}
              onClick={() => {
                if (retained) {
                  setRecoverConfirm(true);
                  return;
                }
                if (raw)
                  void confirmDirectorSave(
                    client,
                    nodeID,
                    client.getDocumentEpoch(),
                    raw,
                  )
                    .then(() => setError(""))
                    .catch((e) => setError(e.message));
              }}
            >
              <Save />
              <span className="max-lg:sr-only">保存</span>
            </Button>
          )}
        </Toolbar>
        <Button
          className="max-sm:ml-auto"
          variant="ghost"
          size="icon-sm"
          aria-label={compact ? "全屏编辑导演台" : returnLabel}
          onClick={compact ? onExpand : requestExit}
        >
          {compact ? <Maximize2 /> : <X />}
        </Button>
      </header>
      {error && <FeedbackToast message={error} />}
      {recovery.status && (
        <Typeset role="status" className="px-3 text-xs">
          {recovery.status}
        </Typeset>
      )}
      {retained && (
        <div className="flex items-center gap-2 px-3 text-xs">
          <Button
            size="sm"
            disabled={readOnly}
            onClick={() => setRecoverConfirm(true)}
          >
            恢复未提交编辑
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              saveAs(
                new Blob(
                  [
                    JSON.stringify({
                      version: 1,
                      canvas_id: canvasID,
                      node_id: nodeID,
                      director: retained,
                    }),
                  ],
                  { type: "application/json" },
                ),
                "导演台恢复文件.json",
              )
            }
          >
            <Download />
            下载恢复文件
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={readOnly}
            onClick={() =>
              void recovery
                .discard()
                .catch(() => setError("恢复稿删除未确认，保留当前内容"))
            }
          >
            放弃恢复稿
          </Button>
        </div>
      )}
      {staging && (
        <DirectorStageDialog
          scene={staging.scene}
          projectID={projectID}
          context={assetContext}
          documentEpoch={staging.scope.epoch}
          stale={
            readOnly ||
            staging.owner !== client ||
            staging.scope.epoch !== documentEpoch ||
            !raw ||
            staging.fingerprint !== directorFingerprint(raw)
          }
          onClose={() => setStaging(null)}
          onApply={(next) => {
            const baseline = importBaseline(staging.scope);
            if (
              staging.owner !== client ||
              !assetContext.isCurrent() ||
              staging.fingerprint !== directorFingerprint(baseline)
            )
              throw new Error("场景已更新，请重新搭景");
            if (!save(next, baseline, staging.scope.epoch))
              throw new Error("未能保存场景，请检查编辑权限后重试");
            setStaging(null);
            setSelected(null);
            setTargetCameraID(null);
            setTime(0);
            setViews((v) => ({
              ...v,
              main: "director",
              preview: "active",
              visible: true,
              split: false,
            }));
            setFocus((v) => v + 1);
          }}
        />
      )}
      <Dialog open={recoverConfirm} onOpenChange={setRecoverConfirm}>
        <DialogContent>
          <DialogTitle>恢复未提交编辑</DialogTitle>
          <DialogDescription>
            替换静态和动态工作区。协作者的新编辑不会合并。
          </DialogDescription>
          <Button
            disabled={readOnly || !retained}
            onClick={() => {
              if (retained && saveDocument(retained)) setRecoverConfirm(false);
            }}
          >
            确认恢复
          </Button>
          <Button variant="ghost" onClick={() => setRecoverConfirm(false)}>
            继续查看当前场景
          </Button>
        </DialogContent>
      </Dialog>
      <Dialog open={exitConfirm} onOpenChange={setExitConfirm}>
        <DialogContent>
          <DialogTitle>编辑尚未保存确认</DialogTitle>
          <DialogDescription>
            {retained ? recovery.status : "请等待服务端确认后再离开。"}
          </DialogDescription>
          <Button onClick={() => setExitConfirm(false)}>继续编辑</Button>
          <Button
            variant="outline"
            disabled={!!retained}
            onClick={() => {
              void client
                .waitForSaved()
                .then(() => {
                  setExitConfirm(false);
                  onClose?.();
                })
                .catch(() => setError("保存尚未确认，请继续处理"));
            }}
          >
            保存并{returnLabel}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setExitConfirm(false);
              onClose?.();
            }}
          >
            保留编辑并{returnLabel}
          </Button>
        </DialogContent>
      </Dialog>
      <div className="director-main">
        {!compact && (
          <aside className="director-assets" hidden={!showAssets}>
            <Typeset as="h3">资产</Typeset>
            <Tabs value={tab} onValueChange={setTab} className="shrink-0">
              <TabsList
                aria-label="资产分类"
                className="grid w-full grid-cols-4 *:px-1 *:text-xs"
              >
                <TabsTrigger value="actors">角色</TabsTrigger>
                <TabsTrigger value="objects">物体</TabsTrigger>
                <TabsTrigger value="backgrounds">背景</TabsTrigger>
                <TabsTrigger value="cameras">机位</TabsTrigger>
              </TabsList>
            </Tabs>
            {tab !== "cameras" && (
              <DirectorAssetLibrary
                projectID={projectID}
                context={assetContext}
                previewsVisible={showAssets}
                refreshKey={assetRefresh}
                tab={tab as "actors" | "objects" | "backgrounds"}
                disabled={readOnly || !!motionPreview}
                beginProjectSelection={beginProjectSelection}
                onActor={(id) => stagePresetPlacement(createDirectorActor(id))}
                onPrimitive={(primitive) =>
                  create({ type: "add-object", primitive })
                }
                onBuiltinModel={(preset) =>
                  stagePresetPlacement(createDirectorModel(preset))
                }
                onLocalImport={(kind) => {
                  retireProjectSelection();
                  setLocalImport({
                    epoch: client.getDocumentEpoch(),
                    mode: scene.mode ?? "static",
                    kind,
                    objectID: crypto.randomUUID(),
                    projectID,
                  });
                }}
                projectPickerTrigger={projectPickerTrigger}
                onProjectPicker={openProjectPicker}
                onCanvasPicker={(kind) => {
                  retireProjectSelection();
                  cancelBackgroundRequest();
                  setCanvasBackground({
                    kind,
                    epoch: client.getDocumentEpoch(),
                    mode: scene.mode ?? "static",
                    projectID,
                  });
                }}
              />
            )}
            {tab === "backgrounds" && scene.panorama && (
              <>
                <NumberField
                  label="全景旋转（度）"
                  value={((scene.panorama.rotation ?? 0) * 180) / Math.PI}
                  min={-180}
                  max={180}
                  disabled={readOnly}
                  onChange={(degrees) =>
                    save({
                      ...scene,
                      panorama: {
                        ...scene.panorama,
                        rotation: (degrees * Math.PI) / 180,
                      },
                    })
                  }
                />
                <Button
                  variant="ghost"
                  disabled={readOnly}
                  onClick={() => save({ ...scene, panorama: undefined })}
                >
                  移除全景
                </Button>
              </>
            )}
            {tab === "cameras" && (
              <Input
                aria-label="搜索机位"
                placeholder="搜索机位"
                value={assetSearch}
                onChange={(event) => setAssetSearch(event.target.value)}
              />
            )}
            {tab === "cameras" && (
              <div className="director-palette">
                {DIRECTOR_CAMERA_PRESETS.filter(([, label]) =>
                  label.includes(assetSearch),
                ).map(([kind, label]) => (
                  <Button
                    key={kind}
                    variant="secondary"
                    disabled={readOnly}
                    onClick={() => {
                      try {
                        const target =
                          selected?.kind === "object"
                            ? scene.objects.find(
                                (item) => item.id === selected.id,
                              )
                            : undefined;
                        const camera = directorCameraPreset(
                          kind,
                          target
                            ? {
                                id: target.id,
                                position: sampleDirectorTransform(
                                  target.transform,
                                  target.keyframes,
                                  currentTime,
                                ).position,
                              }
                            : undefined,
                          directorView.current?.(),
                        );
                        if (
                          save({
                            ...scene,
                            cameras: [...scene.cameras, camera],
                          })
                        )
                          select({ kind: "camera", id: camera.id });
                      } catch (cause) {
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : "机位创建失败",
                        );
                      }
                    }}
                  >
                    <Camera />
                    {label}
                  </Button>
                ))}
              </div>
            )}
          </aside>
        )}
        <div className="director-stage @container/stage flex flex-col">
          {!compact && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2 py-1">
              {!cameraMode && (
                <Toolbar
                  role="toolbar"
                  aria-label="场景工具"
                  className="gap-0 @xl/stage:flex-1"
                >
                  <ToggleGroup
                    aria-label="变换模式"
                    type="single"
                    size="sm"
                    spacing={0}
                    value={tool}
                    onValueChange={(mode) => {
                      if (mode) setTool(mode as DirectorTool);
                    }}
                  >
                    {(
                      [
                        ["select", MousePointer2, "选择"],
                        ["translate", Move, "移动"],
                        ["rotate", RotateCw, "旋转"],
                        ["scale", Scaling, "缩放"],
                      ] as const
                    ).map(([mode, Icon, label]) => (
                      <ToggleGroupItem
                        key={mode}
                        value={mode}
                        aria-label={label}
                        title={label}
                      >
                        <Icon />
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="聚焦选中对象"
                    title="聚焦选中对象"
                    onClick={() => setFocus((v) => v + 1)}
                  >
                    <Focus />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="落地"
                    title="落地"
                    disabled={!selected || locked}
                    onClick={() => {
                      const grounded =
                        selected && groundSelection.current?.(selected);
                      if (grounded) transform(grounded);
                    }}
                  >
                    <ArrowDownToLine />
                  </Button>
                </Toolbar>
              )}
              <ToggleGroup
                type="single"
                variant="outline"
                spacing={0}
                size="sm"
                aria-label="视角模式"
                className={cn(
                  "mx-auto",
                  !cameraMode &&
                    "@max-xl/stage:order-first @max-xl/stage:basis-full @max-xl/stage:justify-center",
                )}
                value={cameraMode ? "camera" : main}
                onValueChange={(main) => {
                  if (main) setViews({ ...views, main });
                }}
              >
                <ToggleGroupItem value="director">导演视角</ToggleGroupItem>
                <ToggleGroupItem
                  value="camera"
                  disabled={!cameraID || !!placement}
                >
                  机位视角
                </ToggleGroupItem>
                <ToggleGroupItem value="plan">2D 调度</ToggleGroupItem>
              </ToggleGroup>
              {cameraMode ? (
                cameraPicker
              ) : (
                <Toolbar
                  role="toolbar"
                  aria-label="取景"
                  className="ml-auto justify-end gap-0 @xl/stage:flex-1"
                >
                  <Button
                    variant={views.split ? "secondary" : "ghost"}
                    size="sm"
                    className="px-1.5"
                    aria-pressed={views.split}
                    title={views.split ? "退出分屏" : "分屏"}
                    onClick={() =>
                      setViews({ ...views, split: !views.split, visible: true })
                    }
                  >
                    <Columns2 />
                    <span className="@max-xl/stage:sr-only">
                      {views.split ? "退出分屏" : "分屏"}
                    </span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    title={views.visible ? "收起预览" : "展开预览"}
                    aria-label={views.visible ? "收起预览" : "展开预览"}
                    onClick={() =>
                      setViews({
                        ...views,
                        visible: !views.visible,
                        split: false,
                      })
                    }
                  >
                    {views.visible ? <EyeOff /> : <Eye />}
                  </Button>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="预览设置"
                        title="预览设置"
                      >
                        <SlidersHorizontal />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      data-canvas-no-zoom
                      className="gap-4"
                    >
                      {cameraPicker}

                      {views.visible && !views.split && (
                        <div className="grid gap-2">
                          <Typeset as="span" variant="caption">
                            预览窗口大小
                          </Typeset>
                          <Slider
                            aria-label="预览窗口大小"
                            min={directorPreviewPercent.min}
                            max={directorPreviewPercent.max}
                            step={directorPreviewPercent.step}
                            value={[views.previewPercent]}
                            onValueChange={([previewPercent]) =>
                              setViews({ ...views, previewPercent })
                            }
                          />
                        </div>
                      )}
                      <ToggleGroup
                        type="multiple"
                        aria-label="显示辅助信息"
                        variant="outline"
                        spacing={0}
                        size="sm"
                        value={(["names", "paths", "height"] as const).filter(
                          (key) => views[key],
                        )}
                        onValueChange={(enabled) =>
                          setViews({
                            ...views,
                            names: enabled.includes("names"),
                            paths: enabled.includes("paths"),
                            height: enabled.includes("height"),
                          })
                        }
                      >
                        <ToggleGroupItem value="names">名称</ToggleGroupItem>
                        <ToggleGroupItem value="paths">路径</ToggleGroupItem>
                        <ToggleGroupItem value="height">
                          高度参考
                        </ToggleGroupItem>
                      </ToggleGroup>
                    </PopoverContent>
                  </Popover>
                </Toolbar>
              )}
            </div>
          )}
          {motionPreview && (
            <Typeset
              as="div"
              role="status"
              className="director-placement-banner"
            >
              动作预览尚未应用；结束预览后可拍摄或导出
            </Typeset>
          )}
          {placement && (
            <div className="director-placement-banner" role="status">
              点击地面放置 {placement.object.name}
              {!!placement.remaining?.length &&
                `（另有 ${placement.remaining.length} 个待放置）`}
              <Button variant="ghost" size="sm" onClick={cancelPlacement}>
                取消
              </Button>
            </div>
          )}
          <DirectorViewport
            context={assetContext}
            documentEpoch={documentEpoch}
            views={viewportViews}
            onPreviewChange={(patch) => setViews((v) => ({ ...v, ...patch }))}
            previewObjectID={motionPreview?.object.id ?? null}
            targetCameraID={
              selected?.kind === "camera" && targetCameraID === selected.id
                ? targetCameraID
                : null
            }
            onTargetSelect={(id) => {
              select({ kind: "camera", id });
              setTargetCameraID(id);
            }}
            onTargetTransform={(id, target) => {
              const original = gesture.current;
              gesture.current = null;
              if (!original) return;
              const originalCamera = original.scene.cameras.find(
                (camera) => camera.id === id,
              );
              if (!originalCamera || originalCamera.locked || readOnly) return;
              try {
                const patch =
                  original.scene.mode === "dynamic"
                    ? keyDirectorCamera(
                        originalCamera,
                        Math.round(currentTime * fps) / fps,
                        { target },
                      )
                    : { target };
                save(
                  editDirector(original.scene, {
                    type: "entity",
                    selection: { kind: "camera", id },
                    patch: { ...patch, look_at_mode: "coordinates" },
                  }),
                  original.document,
                  original.epoch,
                );
              } catch (cause) {
                setError(
                  cause instanceof Error ? cause.message : "注视点无法保存",
                );
              }
            }}
            scene={
              placementScene ?? previewScene ?? motionPreviewScene ?? scene
            }
            placement={placement?.object.id}
            onPlace={(position) => {
              if (
                !placement ||
                placedObjectIDs.current.has(placement.object.id)
              )
                return;
              try {
                importBaseline({
                  epoch: placement.epoch,
                  mode: placement.scene.mode ?? "static",
                  projectID: placement.projectID,
                });
              } catch (cause) {
                setError(
                  cause instanceof Error ? cause.message : "无法放置素材",
                );
                return;
              }
              const object = {
                ...placement.object,
                transform: { ...placement.object.transform, position },
              };
              retireProjectSelection();
              if (
                save(
                  {
                    ...placement.scene,
                    objects: [...placement.scene.objects, object],
                  },
                  placement.document,
                  placement.epoch,
                )
              ) {
                placedObjectIDs.current.add(object.id);
                const [following, ...remaining] = placement.remaining ?? [];
                const baseline = client
                  .getSnapshot()
                  .document?.nodes.find((node) => node.id === nodeID)
                  ?.serviceData?.config?.director;
                setPlacement(
                  following && baseline
                    ? {
                        ...placement,
                        object: following,
                        remaining,
                        document: baseline,
                        scene: activeDirectorScene(
                          validateDirectorDocument(baseline),
                        ),
                      }
                    : null,
                );
                select({ kind: "object", id: object.id });
              }
            }}
            time={
              motionPreview && selected?.id === motionPreview.object.id
                ? motionPreview.time
                : currentTime
            }
            selected={selected}
            tool={tool}
            writable={
              !readOnly && !playing && !path && !placement && !motionPreview
            }
            projectID={projectID}
            compact={compact}
            focus={focus}
            onSelect={select}
            onGestureCancel={() => {
              gesture.current = null;
            }}
            onGestureStart={() => {
              if (raw)
                gesture.current = {
                  scene,
                  document: raw,
                  epoch: client.getDocumentEpoch(),
                };
              setPlaying(false);
            }}
            onTransform={(selection, value) => {
              const original = gesture.current;
              gesture.current = null;
              if (original)
                transform(
                  value,
                  selection,
                  original.scene,
                  original.epoch,
                  original.document,
                );
            }}
            onError={onError}
            onModelInfo={(info) =>
              setModelInfo((current) => ({ ...current, [info.objectID]: info }))
            }
            onGroundReady={(ground) => {
              groundSelection.current = ground;
            }}
            onViewReady={(view) => {
              directorView.current = view;
            }}
            onVideoReady={(exporter) => setVideoExporter(() => exporter)}
            onCaptureReady={(capture) => setCapture(() => capture)}
            onNodePosesReady={(snapshot) => {
              nodePoses.current = snapshot;
            }}
            onPosesReady={(snapshot) => {
              poses.current = snapshot;
            }}
          />
        </div>
        {!compact && (
          <aside className="director-properties" hidden={!showProperties}>
            <Typeset as="h3">对象</Typeset>
            <div className="director-tree">
              {(
                [
                  ["object", scene.objects],
                  ["camera", scene.cameras],
                  ["light", scene.lights],
                ] as const
              ).flatMap(([kind, items]) =>
                items.map((item) => (
                  <div
                    key={`${kind}:${item.id}`}
                    className="director-tree-item"
                  >
                    <Button
                      variant={
                        selected?.id === item.id && selected.kind === kind
                          ? "secondary"
                          : "ghost"
                      }
                      size="sm"
                      className="min-w-0 flex-1 justify-start truncate"
                      onClick={() => select({ kind, id: item.id })}
                    >
                      {item.name}
                    </Button>
                    {kind === "camera" && (
                      <Button
                        variant={
                          targetCameraID === item.id ? "secondary" : "ghost"
                        }
                        size="icon-sm"
                        aria-label={`选择注视点 ${item.name}`}
                        onClick={() => {
                          select({ kind: "camera", id: item.id });
                          setTargetCameraID(item.id);
                        }}
                      >
                        <Crosshair />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${item.locked ? "解锁" : "锁定"} ${item.name}`}
                      disabled={readOnly}
                      onClick={() =>
                        edit({
                          type: "entity",
                          selection: { kind, id: item.id },
                          patch: { locked: !item.locked },
                        })
                      }
                    >
                      {item.locked ? <Lock /> : <Unlock />}
                    </Button>
                    {kind === "object" && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${"visible" in item && item.visible ? "隐藏" : "显示"} ${item.name}`}
                        disabled={readOnly}
                        onClick={() =>
                          edit({
                            type: "entity",
                            selection: { kind, id: item.id },
                            patch: {
                              visible: !("visible" in item && item.visible),
                            },
                          })
                        }
                      >
                        {"visible" in item && item.visible ? (
                          <Eye />
                        ) : (
                          <EyeOff />
                        )}
                      </Button>
                    )}
                  </div>
                )),
              )}
            </div>
            <Typeset as="h3">属性</Typeset>
            {entity && selected && evaluated ? (
              <div className="director-fields">
                <Label className="director-field">
                  名称
                  <Input
                    aria-label="对象名称"
                    value={entity.name}
                    disabled={locked}
                    onChange={(e) =>
                      edit({
                        type: "entity",
                        selection: selected,
                        patch: { name: e.target.value },
                      })
                    }
                  />
                </Label>
                {(["position", "rotation", "scale"] as const).map((field) => (
                  <div key={field}>
                    <Typeset as="span" className="text-xs text-foreground/45">
                      {
                        {
                          position: "位置",
                          rotation: "旋转（度）",
                          scale: "缩放",
                        }[field]
                      }
                    </Typeset>
                    <div className="director-vector">
                      {["X", "Y", "Z"].map((axis, index) => (
                        <NumberField
                          key={axis}
                          label={`${field === "position" ? "位置（米）" : field === "rotation" ? "旋转（度）" : "缩放"} ${axis}`}
                          value={
                            evaluated[field][index] *
                            (field === "rotation" ? 180 / Math.PI : 1)
                          }
                          min={field === "scale" ? 0.01 : undefined}
                          disabled={locked}
                          onChange={(number) => {
                            const vector = [...evaluated[field]];
                            vector[index] =
                              number *
                              (field === "rotation" ? Math.PI / 180 : 1);
                            transform(
                              { ...evaluated, [field]: vector },
                              selected,
                              scene,
                              client.getDocumentEpoch(),
                              raw,
                              field,
                            );
                          }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
                {object && (
                  <Label className="director-field">
                    颜色
                    <Input
                      type="color"
                      aria-label="对象颜色"
                      value={object.color}
                      disabled={locked}
                      onChange={(e) =>
                        edit({
                          type: "entity",
                          selection: selected,
                          patch: { color: e.target.value },
                        })
                      }
                    />
                  </Label>
                )}
                {object && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={locked}
                    onClick={() =>
                      edit({
                        type: "entity",
                        selection: selected!,
                        patch: {
                          color:
                            object.kind === "primitive"
                              ? DIRECTOR_COLORS.primitive
                              : DIRECTOR_COLORS.white,
                        },
                      })
                    }
                  >
                    恢复原色
                  </Button>
                )}
                {object && (
                  <NumberField
                    label="不透明度"
                    value={object.opacity ?? 1}
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={locked}
                    onChange={(opacity) =>
                      edit({
                        type: "entity",
                        selection: selected,
                        patch: { opacity },
                      })
                    }
                  />
                )}
                {object?.builtin_actor && (
                  <DirectorBodyEditor
                    object={object}
                    disabled={locked || scene.mode === "dynamic"}
                    onChange={(patch) =>
                      edit({ type: "entity", selection: selected, patch })
                    }
                  />
                )}
                {object?.kind === "actor" && (
                  <Choice
                    label="姿势"
                    value={object.pose ?? "stand"}
                    disabled={locked || scene.mode === "dynamic"}
                    items={[
                      ["neutral", "默认姿势"],
                      ["stand", "站立"],
                      ["t_pose", "T 字姿势"],
                      ["sit", "坐姿"],
                      ["squat", "蹲姿"],
                      ["kneel_single", "单膝跪"],
                      ["kneel_double", "双膝跪"],
                      ["walk", "行走"],
                      ["run", "跑步"],
                      ["hands_hips", "叉腰"],
                      ["bow", "鞠躬"],
                      ["wave", "挥手"],
                      ["think", "思考"],
                      ["arms_crossed", "抱臂"],
                      ["phone", "看手机"],
                      ["lean", "倚靠"],
                      ["fight", "格斗"],
                      ["kick", "踢腿"],
                      ["throw", "投掷"],
                      ["push", "推举"],
                      ["reach", "伸手"],
                    ]}
                    onChange={(pose) =>
                      edit({
                        type: "entity",
                        selection: selected,
                        patch: {
                          pose,
                          bone_overrides: {},
                          frozen_bones: {},
                          frozen_nodes: {},
                        },
                      })
                    }
                  />
                )}
                {object &&
                  (object.asset_id || object.builtin_actor) &&
                  object.kind !== "billboard" && (
                    <div className="space-y-3" key={object.id}>
                      {scene.mode !== "dynamic" && (
                        <DirectorPoseEditor
                          nodePaths={modelInfo[object.id]?.bonePaths}
                          rest={modelInfo[object.id]?.rest}
                          object={object}
                          disabled={locked}
                          onChange={(patch) =>
                            edit({ type: "entity", selection: selected, patch })
                          }
                        />
                      )}
                      <DirectorMotionLibrary
                        key={JSON.stringify([
                          previewOwner.generation,
                          object.id,
                          scene.mode,
                        ])}
                        object={object}
                        info={modelInfo[object.id]}
                        dynamic={scene.mode === "dynamic"}
                        time={currentTime}
                        duration={duration}
                        disabled={readOnly || !!object.locked}
                        onChange={(patch) => {
                          if (!canPublishPreview()) return;
                          setMotionPreview(null);
                          edit({ type: "entity", selection: selected, patch });
                        }}
                        onPreview={(preview) => {
                          if (canPublishPreview()) setMotionPreview(preview);
                        }}
                        onCapturePose={() => poses.current?.()[object.id] ?? {}}
                      />
                      <DirectorMotionEditor
                        key={object.id}
                        object={object}
                        info={modelInfo[object.id]}
                        dynamic={scene.mode === "dynamic"}
                        time={currentTime}
                        duration={duration}
                        disabled={locked}
                        onChange={(patch) =>
                          edit({ type: "entity", selection: selected, patch })
                        }
                      />
                    </div>
                  )}
                {camera && (
                  <>
                    <NumberField
                      label="视场角"
                      value={cameraView?.fov ?? camera.fov}
                      min={1}
                      max={179}
                      disabled={locked}
                      onChange={(fov) => cameraOptics({ fov })}
                    />
                    <NumberField
                      label="画面倾斜 (°)"
                      value={((cameraView?.roll ?? 0) * 180) / Math.PI}
                      min={-180}
                      max={180}
                      disabled={locked}
                      onChange={(degrees) =>
                        cameraOptics({ roll: (degrees * Math.PI) / 180 })
                      }
                    />
                    <Choice
                      label="注视方式"
                      value={camera.look_at_mode || "coordinates"}
                      disabled={locked}
                      items={[
                        ["coordinates", "坐标"],
                        ["rotation", "旋转"],
                        ["object", "对象"],
                      ]}
                      onChange={(look_at_mode) =>
                        edit({
                          type: "entity",
                          selection: selected,
                          patch: { look_at_mode },
                        })
                      }
                    />
                    {camera.look_at_mode === "object" ? (
                      <Choice
                        label="注视对象"
                        value={camera.look_at_object_id ?? "none"}
                        disabled={locked}
                        items={[
                          ["none", "请选择"],
                          ...scene.objects.map((o): [string, string] => [
                            o.id,
                            o.name,
                          ]),
                        ]}
                        onChange={(id) =>
                          edit({
                            type: "entity",
                            selection: selected,
                            patch: {
                              look_at_object_id: id === "none" ? undefined : id,
                            },
                          })
                        }
                      />
                    ) : (
                      <div className="director-vector">
                        {["X", "Y", "Z"].map((axis, i) => (
                          <NumberField
                            key={axis}
                            label={`注视 ${axis}`}
                            value={cameraView?.target[i] ?? camera.target[i]}
                            disabled={locked}
                            onChange={(v) => {
                              const target = [
                                ...(cameraView?.target ?? camera.target),
                              ];
                              target[i] = v;
                              cameraOptics({ target });
                            }}
                          />
                        ))}
                      </div>
                    )}
                    <Button
                      variant="outline"
                      disabled={readOnly}
                      onClick={() =>
                        edit({ type: "add-shot", cameraID: camera.id })
                      }
                    >
                      使用此机位新建镜头
                    </Button>
                  </>
                )}
                {light && (
                  <>
                    {(light.type === "directional" ||
                      light.type === "spot") && (
                      <>
                        <NumberField
                          label="水平角度（度）"
                          value={
                            directorLightAngles(light.transform.rotation)
                              .horizontal
                          }
                          min={-180}
                          max={180}
                          disabled={locked}
                          onChange={(horizontal) =>
                            edit({
                              type: "entity",
                              selection: selected,
                              patch: {
                                transform: {
                                  ...light.transform,
                                  rotation: directorLightRotation(
                                    horizontal,
                                    directorLightAngles(
                                      light.transform.rotation,
                                    ).elevation,
                                  ),
                                },
                              },
                            })
                          }
                        />
                        <NumberField
                          label="照射高度角（度）"
                          value={
                            directorLightAngles(light.transform.rotation)
                              .elevation
                          }
                          min={-90}
                          max={90}
                          disabled={locked}
                          onChange={(elevation) =>
                            edit({
                              type: "entity",
                              selection: selected,
                              patch: {
                                transform: {
                                  ...light.transform,
                                  rotation: directorLightRotation(
                                    directorLightAngles(
                                      light.transform.rotation,
                                    ).horizontal,
                                    elevation,
                                  ),
                                },
                              },
                            })
                          }
                        />
                      </>
                    )}
                    <Choice
                      label="灯光类型"
                      value={light.type}
                      items={[
                        ["directional", "平行光"],
                        ["point", "点光源"],
                        ["spot", "聚光灯"],
                        ["ambient", "环境光"],
                      ]}
                      disabled={locked}
                      onChange={(type) =>
                        edit({
                          type: "entity",
                          selection: selected,
                          patch: { type },
                        })
                      }
                    />
                    <NumberField
                      label="灯光强度"
                      value={light.intensity}
                      min={0}
                      max={100}
                      disabled={locked}
                      onChange={(intensity) =>
                        edit({
                          type: "entity",
                          selection: selected,
                          patch: { intensity },
                        })
                      }
                    />
                    <Label className="director-field">
                      灯光颜色
                      <Input
                        type="color"
                        value={light.color}
                        disabled={locked}
                        onChange={(e) =>
                          edit({
                            type: "entity",
                            selection: selected,
                            patch: { color: e.target.value },
                          })
                        }
                      />
                    </Label>
                  </>
                )}
                {scene.mode === "dynamic" && selected.kind !== "light" && (
                  <Button
                    variant="outline"
                    disabled={locked}
                    onClick={() => {
                      if (raw) {
                        setPlaying(false);
                        setPath({
                          scene,
                          selection: selected,
                          document: raw,
                          epoch: client.getDocumentEpoch(),
                        });
                      }
                    }}
                  >
                    {selected.kind === "camera" ? "添加运镜" : "绘制移动路径"}
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() => {
                    edit({ type: "remove", selection: selected });
                  }}
                >
                  <Trash2 />
                  删除对象
                </Button>
              </div>
            ) : (
              <div className="director-fields">
                <Choice
                  label="添加光源"
                  value="none"
                  items={[
                    ["none", "选择光源"],
                    ["directional", "平行光"],
                    ["point", "点光源"],
                    ["spot", "聚光灯"],
                    ["ambient", "环境光"],
                  ]}
                  disabled={readOnly}
                  onChange={(light) => {
                    if (light !== "none") create({ type: "add-light", light });
                  }}
                />
                <Choice
                  label="环境预设"
                  value="custom"
                  items={[
                    ["custom", "自定义"],
                    ...DIRECTOR_ENVIRONMENTS.map(
                      ([value, label]): [string, string] => [value, label],
                    ),
                  ]}
                  disabled={readOnly}
                  onChange={(preset) => {
                    if (preset !== "custom")
                      save(applyDirectorEnvironment(scene, preset));
                  }}
                />
                <Typeset variant="caption">
                  应用预设会替换主光、补光和轮廓光。
                </Typeset>
                <Label className="director-field">
                  背景颜色
                  <Input
                    aria-label="背景颜色"
                    type="color"
                    value={scene.background}
                    disabled={readOnly}
                    onChange={(e) =>
                      save({ ...scene, background: e.target.value })
                    }
                  />
                </Label>
                <NumberField
                  label="曝光"
                  value={scene.exposure ?? 1.05}
                  min={0.1}
                  max={5}
                  step={0.05}
                  disabled={readOnly}
                  onChange={(exposure) => save({ ...scene, exposure })}
                />
                <NumberField
                  label="环境强度"
                  value={scene.environment_intensity}
                  min={0}
                  max={10}
                  disabled={readOnly}
                  onChange={(environment_intensity) =>
                    save({ ...scene, environment_intensity })
                  }
                />
                <Label className="director-field">
                  地面颜色
                  <Input
                    type="color"
                    aria-label="地面颜色"
                    value={scene.ground?.color ?? DIRECTOR_COLORS.ground}
                    disabled={readOnly}
                    onChange={(e) =>
                      save({
                        ...scene,
                        ground: {
                          visible: true,
                          opacity: 1,
                          height: 0,
                          ...scene.ground,
                          color: e.target.value,
                        },
                      })
                    }
                  />
                </Label>
                <NumberField
                  label="地面透明度"
                  value={scene.ground?.opacity ?? 1}
                  min={0}
                  max={1}
                  disabled={readOnly}
                  onChange={(opacity) =>
                    save({
                      ...scene,
                      ground: {
                        visible: true,
                        height: 0,
                        ...scene.ground,
                        opacity,
                      },
                    })
                  }
                />
                <Button
                  variant="outline"
                  disabled={readOnly}
                  onClick={() =>
                    save({
                      ...scene,
                      ground: {
                        height: 0,
                        opacity: 1,
                        ...scene.ground,
                        visible: !scene.ground?.visible,
                      },
                    })
                  }
                >
                  {scene.ground?.visible ? "隐藏地面" : "显示地面"}
                </Button>
                <Button
                  variant="outline"
                  disabled={readOnly}
                  onClick={() =>
                    save({ ...scene, grid_visible: !scene.grid_visible })
                  }
                >
                  {scene.grid_visible ? "隐藏网格" : "显示网格"}
                </Button>
                <Button
                  variant="outline"
                  disabled={readOnly}
                  onClick={() =>
                    save({ ...scene, grid_snap: !scene.grid_snap })
                  }
                >
                  {scene.grid_snap ? "关闭吸附" : "开启吸附"}
                </Button>
                <Choice
                  label="画幅"
                  value={scene.aspect_ratio || "16:9"}
                  items={directorRatioOptions}
                  disabled={readOnly}
                  onChange={(aspect_ratio) => save({ ...scene, aspect_ratio })}
                />
              </div>
            )}
          </aside>
        )}
      </div>
      {!compact && scene.mode === "dynamic" && (
        <Collapsible
          open={timelineOpen}
          onOpenChange={setTimelineOpen}
          className="flex max-h-2/5 shrink-0 flex-col gap-3 overflow-auto border-t p-3 *:shrink-0"
        >
          <Toolbar
            role="toolbar"
            aria-label="镜头预演"
            className="flex-wrap gap-1.5"
          >
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={timelineOpen ? "收起时间轴" : "展开时间轴"}
                title={timelineOpen ? "收起时间轴" : "展开时间轴"}
              >
                <PanelBottom />
              </Button>
            </CollapsibleTrigger>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="撤销"
              disabled={
                readOnly || !history.available(scene.mode ?? "static", "undo")
              }
              onClick={() => applyHistory("undo")}
            >
              <Undo2 />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="重做"
              disabled={
                readOnly || !history.available(scene.mode ?? "static", "redo")
              }
              onClick={() => applyHistory("redo")}
            >
              <Redo2 />
            </Button>
            <Choice
              label="镜头"
              value={scene.active_shot_id}
              items={scene.shots.map((s) => [s.id, s.name])}
              disabled={readOnly}
              onChange={(active_shot_id) => {
                setPlaying(false);
                setTime(0);
                save({ ...scene, active_shot_id });
              }}
            />
            {shot && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="镜头设置"
                    title="镜头设置"
                  >
                    <Settings2 />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  data-canvas-no-zoom
                  align="start"
                  className="gap-3"
                >
                  <Choice
                    label="镜头机位"
                    value={shot.camera_id}
                    items={scene.cameras.map((camera) => [
                      camera.id,
                      camera.name,
                    ])}
                    disabled={readOnly}
                    onChange={(camera_id) =>
                      edit({ type: "shot", id: shot.id, patch: { camera_id } })
                    }
                  />
                  <NumberField
                    label="时长（秒）"
                    value={shot.duration}
                    min={0.1}
                    max={3600}
                    disabled={readOnly}
                    onChange={(duration) =>
                      edit({ type: "shot", id: shot.id, patch: { duration } })
                    }
                  />
                  <Choice
                    label="帧率"
                    value={String(shot.fps)}
                    items={[24, 25, 30, 50, 60].map((fps) => [
                      String(fps),
                      `${fps}fps`,
                    ])}
                    disabled={readOnly}
                    onChange={(fps) =>
                      edit({
                        type: "shot",
                        id: shot.id,
                        patch: { fps: Number(fps) },
                      })
                    }
                  />
                  <Toolbar className="justify-between">
                    {([-1, 1] as const).map((direction) => (
                      <Button
                        key={direction}
                        variant="ghost"
                        size="sm"
                        disabled={
                          readOnly ||
                          scene.shots.indexOf(shot) + direction < 0 ||
                          scene.shots.indexOf(shot) + direction >=
                            scene.shots.length
                        }
                        onClick={() => {
                          const shots = [...scene.shots],
                            index = shots.indexOf(shot);
                          [shots[index], shots[index + direction]] = [
                            shots[index + direction],
                            shots[index],
                          ];
                          save({ ...scene, shots });
                        }}
                      >
                        {direction < 0 ? "前移镜头" : "后移镜头"}
                      </Button>
                    ))}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="删除当前镜头"
                      disabled={readOnly || scene.shots.length < 2}
                      onClick={() => edit({ type: "remove-shot", id: shot.id })}
                    >
                      <Trash2 />
                    </Button>
                  </Toolbar>
                </PopoverContent>
              </Popover>
            )}
            <div className="flex-1" />
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={loop}
              onClick={() => setLoop(!loop)}
            >
              循环
            </Button>
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label={playing ? "暂停预演" : "播放预演"}
              disabled={scene.mode !== "dynamic"}
              onClick={() => {
                if (currentTime >= duration) setTime(0);
                setPlaying(!playing);
              }}
            >
              {playing ? <Pause /> : <Play />}
            </Button>
            <Typeset as="span" className="text-xs tabular-nums">
              {currentTime.toFixed(2)} / {duration.toFixed(2)}
            </Typeset>
            <Button
              size="sm"
              variant="outline"
              disabled={!animated || locked}
              onClick={() =>
                selected &&
                evaluated &&
                edit({
                  type: "keyframe",
                  selection: selected,
                  time: Math.round(currentTime * fps) / fps,
                  transform: evaluated,
                })
              }
            >
              <Plus />
              记录关键帧
            </Button>
          </Toolbar>
          <CollapsibleContent className="flex flex-col gap-3">
            <Slider
              aria-label="预演时间"
              min={0}
              max={duration}
              step={1 / fps}
              value={[currentTime]}
              onValueChange={([time]) => {
                setTime(time);
                setPlaying(false);
              }}
            />
            <DirectorTimeline
              scene={scene}
              time={currentTime}
              duration={duration}
              fps={fps}
              disabled={readOnly}
              onTime={(time) => {
                setTime(time);
                setPlaying(false);
              }}
              onSelect={select}
              onChange={(next) => save(next)}
            />
          </CollapsibleContent>
        </Collapsible>
      )}
      <Dialog
        open={help}
        onOpenChange={(open) => (open ? setHelp(true) : closeHelp())}
      >
        <DialogContent>
          <DialogTitle>导演视角操作</DialogTitle>
          <DialogDescription>
            点击场景后使用键盘移动和旋转视角。
          </DialogDescription>
          <Typeset>Q 下降 · W 前进 · E 上升 · A 向左 · S 后退 · D 向右</Typeset>
          <Typeset>I 上转 · J 左转 · K 下转 · L 右转 · Shift 加速</Typeset>
          <Typeset>
            0 选择 · 1 移动 · 2 旋转 · 3 缩放 · G 落地 · Esc 取消拖拽
          </Typeset>
          <Button onClick={closeHelp}>知道了</Button>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!switchMode}
        onOpenChange={(open) => {
          if (!open) setSwitchMode(null);
        }}
      >
        <DialogContent data-canvas-no-zoom>
          <DialogTitle>
            {switchMode === "dynamic" ? "切换到动态预演" : "切换到静态预演"}
          </DialogTitle>
          <DialogDescription>
            {switchMode === "dynamic"
              ? "是否同步静态场景？同步将保留动态时间轴，角色恢复默认姿势。"
              : "是否将当前帧冻结并同步到静态场景？动态时间轴将保留。"}
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSwitchMode(null)}>
              取消
            </Button>
            <Button
              variant="outline"
              disabled={readOnly}
              onClick={() => changeMode(false)}
            >
              不同步
            </Button>
            <Button disabled={readOnly} onClick={() => changeMode(true)}>
              同步
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {path && (
        <DirectorPathEditor
          scene={path.scene}
          selection={path.selection}
          time={currentTime}
          disabled={readOnly}
          onPreview={(next, start) => {
            if (!canPublishPreview() || path.epoch !== documentEpoch) return;
            setPreviewScene(next);
            setTime(start);
            setPlaying(true);
          }}
          onApply={(next) =>
            canPublishPreview() && save(next, path.document, path.epoch)
          }
          onClose={() => {
            setPath(null);
            setPreviewScene(null);
            setPlaying(false);
          }}
        />
      )}
      {localImport && (
        <DirectorImportDialog
          projectID={projectID}
          disabled={readOnly}
          onClose={() => setLocalImport(null)}
          guard={() => {
            importBaseline(localImport);
          }}
          onAdd={async (asset) => {
            const baseline = importBaseline(localImport);
            setAssetRefresh((value) => value + 1);
            if (
              asset.project_id !== localImport.projectID ||
              asset.kind !== "model" ||
              !asset.id
            )
              throw new Error("模型归属不匹配");
            const next = activeDirectorScene(
              validateDirectorDocument(baseline),
            );
            setPlacement({
              object: {
                id: localImport.objectID,
                name: asset.file_name?.slice(0, 128) || "模型",
                kind: localImport.kind,
                asset_id: asset.id,
                transform: directorTransform(),
                color: DIRECTOR_COLORS.white,
                visible: true,
                cast_shadow: true,
                receive_shadow: true,
                keyframes: [],
              },
              document: baseline,
              scene: next,
              epoch: localImport.epoch,
              projectID: localImport.projectID,
            });
            setPlaying(false);
          }}
        />
      )}
      {canvasBackground && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeCanvasBackground();
          }}
        >
          <DialogContent>
            <DialogTitle>从画布选择背景</DialogTitle>
            <DialogDescription>选择已保存的图片节点。</DialogDescription>
            {(view.document?.nodes ?? []).filter(
              (node) =>
                node.type === "image" && node.serviceData?.media_ref?.asset_id,
            ).length === 0 && (
              <Typeset variant="body">画布暂无可用图片</Typeset>
            )}
            {(view.document?.nodes ?? [])
              .filter(
                (node) =>
                  node.type === "image" &&
                  node.serviceData?.media_ref?.asset_id,
              )
              .map((node) => (
                <Button
                  key={node.id}
                  variant="outline"
                  disabled={readOnly}
                  onClick={() => {
                    const scope = canvasBackground;
                    const assetID = node.serviceData?.media_ref?.asset_id;
                    if (!assetID) return;
                    cancelBackgroundRequest();
                    const request = new AbortController();
                    backgroundRequest.current = request;
                    const isCurrent = () =>
                      backgroundRequest.current === request &&
                      !request.signal.aborted;
                    void getMediaPreview(
                      { pid: projectID, asset_id: assetID },
                      { signal: request.signal },
                    )
                      .then((result) => {
                        if (!isCurrent()) return;
                        importBaseline(scope);
                        const current = client
                          .getSnapshot()
                          .document?.nodes.find(
                            (candidate) => candidate.id === node.id,
                          );
                        if (
                          current?.serviceData?.media_ref?.asset_id !==
                            assetID ||
                          !result.asset
                        )
                          throw new Error("画布图片已变化，请重新选择");
                        placeProjectAssets([result.asset], {
                          ...scope,
                          kind: "image",
                          objectKind: scope.kind,
                        });
                        closeCanvasBackground();
                      })
                      .catch((cause) => {
                        if (!isCurrent()) return;
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : "背景读取失败",
                        );
                      })
                      .finally(() => {
                        if (backgroundRequest.current === request)
                          backgroundRequest.current = null;
                      });
                  }}
                >
                  {node.title || "图片"}
                </Button>
              ))}
          </DialogContent>
        </Dialog>
      )}
      {picker && (
        <ProjectAssetDialog
          key={picker.id}
          projectID={projectID}
          ownerSignal={picker.controller.signal}
          allowedKinds={[picker.scope.kind]}
          initialKind={picker.scope.kind}
          canvasPresentation
          confirmLabel={
            picker.scope.objectKind === "panorama"
              ? "设为全景背景"
              : "选择并放置"
          }
          onClose={() => picker.controller.abort()}
          onCloseAutoFocus={(event) => {
            const trigger = projectPickerTrigger.current;
            // Radix may have focused the enclosing workspace. Leave a newer
            // picker or a control the user already reached alone.
            if (
              !trigger ||
              pendingProjectSelection.current ||
              !document.activeElement?.contains(trigger)
            )
              return;
            event.preventDefault();
            trigger.focus({ preventScroll: true });
          }}
          onAdd={async (assets) => {
            picker.controller.signal.throwIfAborted();
            placeProjectAssets(assets, picker.scope);
            picker.controller.abort();
          }}
        />
      )}
    </section>
  );
}
