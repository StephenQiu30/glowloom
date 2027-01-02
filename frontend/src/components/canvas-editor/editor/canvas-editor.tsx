"use client";
import { Typeset } from "@/components/ui/typeset";
import type { CanvasSceneController } from "./canvas-scene";
import { isShotVideo } from "@/components/canvas/lib/shot-video";
import {
  canReuseCanvasWindow,
  canvasDetail,
  retainAdjacentShots,
} from "../lib/canvas-overview";
import { CanvasOverview } from "./canvas-overview";
import { canvasAudioComposerForPersistence } from "../lib/canvas-audio-connection-capability.ts";
import { createCanvasCharacter } from "../lib/canvas-character-creation.ts";
import { canvasAssetBatch } from "../lib/canvas-asset-insertion.ts";
import { setSubjectConfig } from "../subject/subject-node-state.ts";
import { CinemaKitPicker } from "../cinema-kit/canvas-cinema-kit.tsx";
import { makeCinemaNode } from "../cinema-kit/cinema-kit-graph.ts";
import {
  cinemaKinds,
  type CinemaKind,
} from "../cinema-kit/cinema-kit-model.ts";
import {
  CanvasMediaSelectionContext,
  isCanvasMediaCandidate,
  type CanvasMediaSelection,
} from "../lib/canvas-media-selection.ts";
import {
  layoutCanvasSelection,
  type CanvasLayoutMode,
} from "../lib/canvas-selection-layout.ts";
import { CanvasTextActions } from "../nodes/canvas-text-actions.tsx";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  changeStickyNote,
  stickyNoteType,
  type NoteSetting,
} from "../lib/canvas-sticky-note.ts";
import { canvasConnectionHandles } from "../constants/canvas-input-ports.ts";
import {
  hasCanvasOverlay,
  isCanvasShortcut,
  isImeComposing,
  applyCanvasNodeResize,
  canvasNodeResizeRect,
  nodeHasResizeGeometry,
  resizeCanvasNode,
  type CanvasResizeHandle,
  type CanvasResizeRect,
  getGroupWrapRect,
  nodeBounds,
  captureCanvasSelection,
  CANVAS_ZOOM_STEP,
  canvasPoint,
  zoomAt,
  Canvas,
  CanvasSession,
  useValue,
  editorShortcut,
  InfiniteCanvas,
  type CanvasViewportInput,
  toShape,
  canvasViewBounds,
} from "@glowloom/canvas";
import { useCanvasGestureClicks } from "./use-canvas-gesture-clicks.ts";
import { canvasNodeAspectRatio } from "../lib/canvas-node-resize.ts";
import {
  containerKind,
  hiddenContainerMemberIDs,
  selectedContainerRoots,
  visibleContainerSelection,
  createContainer,
  setContainerBackground,
} from "../lib/canvas-containers.ts";
import {
  CanvasStackCard,
  CanvasStackGallery,
  CanvasContainerToolbar,
} from "../containers/canvas-container-ui.tsx";
import { downloadRichTextMarkdown } from "../runtime/components/editor/lib/rich-text-download.ts";
import { removeCanvasReferences } from "../lib/canvas-reference-state.ts";
import {
  admitCanvasConnectionGraph,
  type CanvasDocumentIntegration,
  type CanvasWriteBaseline,
  type LibraryCreation,
} from "../types/canvas-document-integration.ts";
import { useCanvasViewState } from "../hooks/use-canvas-view-state.ts";
import {
  compactNodeViewport,
  generatorViewport,
  type CanvasViewState,
} from "../lib/canvas-view-state.ts";
import { createCanvasLayoutSelector } from "../lib/canvas-layout-index.ts";
import {
  isCanvasDomainTarget,
  validateCanvasDomainConnectionPreview,
} from "../lib/canvas-domain-connection-preview.ts";

import type { RichTextDocument } from "../runtime/components/editor/types/rich-text.ts";

import { PreviewImage } from "@/components/canvas/runtime/components/media/preview-image";

import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { dramaData } from "../lib/drama-document";
import { Link2, Forward } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { useRouter } from "next/navigation";
import { useIsMobile } from "@/hooks/use-mobile";
import type {
  Dispatch,
  SetStateAction,
  DragEvent as ReactDragEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  Activity,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useShallow } from "zustand/react/shallow";
import {
  CanvasPreviewRenewal,
  useCanvasFilePreviews,
} from "@/components/canvas/hooks/use-canvas-file-previews";
import {
  canvasPreviewNodes,
  retainCanvasMediaPreviews,
} from "../lib/canvas-media-continuity.ts";
import {
  classifyCanvasRemoteApplication,
  type CanvasRemoteApplication,
} from "../lib/canvas-remote-application.ts";
import { useCanvasMediaSize } from "../hooks/use-canvas-media-size.ts";
import { CanvasDocumentNodePanel } from "../nodes/canvas-document-node-panel.tsx";
import { CanvasConnectionDialog } from "../connections/canvas-connection-dialog.tsx";
import { isDramaKind } from "../lib/drama-document";
import type {
  CanvasAssetTarget,
  CanvasAssetPicker,
} from "../types/canvas-document-integration";
import {
  replaceCanvasNodeAsset,
  removeCanvasNodeAsset,
} from "../lib/canvas-asset-replacement.ts";
import {
  isFixedCanvasMedia,
  isEmptyCanvasMedia,
} from "../lib/canvas-media-source.ts";
import {
  canvasConnectionDirection,
  connectCanvasDocument,
  connectCanvasDocumentSources,
  supportsCanvasConnection,
  updateCanvasDocumentNode,
  validateCanvasConnection,
} from "../lib/canvas-document-connections.ts";
import { notifyError } from "@/components/canvas/runtime/components/feedback/error-notification";
import {
  AssetPickerModal,
  type InsertAssetPayload,
} from "@/components/canvas/runtime/components/assets/picker/asset-picker-modal";
import {
  canvasOriginalFile,
  downloadCanvasOriginal,
} from "@/components/canvas/lib/canvas-original-download";
import { useTransferAbort } from "@/components/canvas/runtime/components/assets/hooks/use-transfer-abort";
import { CanvasConfigComposer } from "../parameters/canvas-config-composer.tsx";
import { CanvasConfigNodePanel } from "../nodes/canvas-config-node-panel.tsx";
import {
  ActiveConnectionPath,
  ConnectionPath,
} from "../connections/canvas-connections.tsx";
import {
  linkAssetNode,
  instantiateCanvasClipboard,
  type CanvasClipboard,
} from "../lib/canvas-clipboard.ts";
import { CanvasNodeContextMenu } from "../controls/canvas-context-menu.tsx";
import {
  ConnectionCreateMenu,
  NodeCreateMenu,
  type PendingConnectionCreate,
} from "../controls/canvas-create-menus.tsx";
import { CanvasNode } from "../nodes/canvas-node.tsx";
import type { CanvasConnectionActivation } from "../nodes/canvas-connection-handle.tsx";
import { CanvasImageDerivation } from "../nodes/canvas-image-derivation.tsx";
import {
  appendCanvasDerivedImages,
  type CanvasImageDerivationKind,
} from "../lib/canvas-image-derivation.ts";
import {
  buildNodeGenerationInputs,
  type NodeGenerationInput,
} from "../lib/canvas-node-generation.ts";
import {
  CanvasNodeHoverToolbar,
  CanvasNodeInfoModal,
} from "../nodes/canvas-node-hover-toolbar.tsx";
import { CanvasNodePromptPanel } from "../nodes/canvas-node-prompt-panel.tsx";
import { CanvasRefreshShell } from "./canvas-refresh-shell.tsx";
import { CanvasSelectionToolbar } from "../controls/canvas-selection-toolbar.tsx";
import {
  changeCanvasColorTags,
  type CanvasColorTag,
} from "../lib/canvas-color-tags.ts";
import {
  adjacentNodeCenter,
  adjacentNodePosition,
  assetPanelLimit,
  assetPromptHeight,
  CANVAS_NODE_GAP,
  SHEET_ACTION_SPACE,
  compactCreationMenu,
  generatorInsets,
  generatorFitsBelow,
  generatorFollowOffset,
  generatorHeight,
  MEDIA_HEADING_INSET,
  generatorCenter,
  generatorPlacement,
  placeCanvasNode,
} from "../lib/canvas-work-area.ts";
import { CanvasSidePanel } from "./canvas-side-panel.tsx";
import { useCanvasSidePanelStore } from "../store/use-canvas-side-panel-store.ts";
import { CanvasToolbar } from "../controls/canvas-toolbar.tsx";
import { CanvasZoomControls } from "../controls/canvas-zoom-controls.tsx";
import {
  ConnectionFlowProvider,
  ConnectionFlowLayer,
} from "../connections/connection-flow-layer.tsx";
import {
  updateConnectionGesture,
  type ConnectionGesture,
} from "../connections/connection-gesture.ts";
import {
  canvasCapacityIssue,
  commitCanvasGraphResult,
  type CanvasGraphResult,
} from "../lib/canvas-graph-commit.ts";
import { LiveWorkspaceStage } from "./workspace-stage";
import { registerBuiltinNodes } from "../nodes/builtin-nodes.tsx";
import { useAppFeedback } from "@/components/canvas/runtime/components/feedback/app-feedback-provider";
import { NODE_SPECS, getNodeSpec } from "../constants/canvas.ts";
import {
  canvasThemes,
  type CanvasBackgroundMode,
} from "../runtime/lib/theme.ts";
import {
  getGenerationCount,
  getInputSummary,
} from "../lib/canvas-generation-helpers.ts";
import {
  applyNodeConfigPatch,
  createCanvasNode,
  connectedNodeCenter,
  imageMetadata,
} from "../lib/canvas-node-factory.ts";
import {
  applyGroupSelection,
  applyUngroupSelection,
  canGroupSelectedNodes,
  canUngroupSelectedNodes,
  findContainingGroupId,
  findGroupDropTarget,
  getConnectionTargetAnchor,
  normalizeConnection,
  snapNodesIntoGroup,
} from "../lib/canvas-node-geometry.ts";
import { fitNodeSize } from "../lib/canvas-node-size.ts";
import {
  createVisibleMentionSelector,
  buildCanvasReferenceIndex,
  indexCanvasInputs,
  getGroupResourceNodes,
  isCanvasReferenceNode,
  type CanvasResourceReference,
} from "../lib/canvas-resource-references.ts";
import {
  captureVideoFrame,
  type VideoFramePosition,
} from "../lib/canvas-video-frame.ts";
import { canvasFrame, fitCanvasNodes } from "../lib/canvas-viewport.ts";
import {
  getNodeDefinition,
  getNodeResizeRatio,
  isBuiltinNodeType as isBuiltinType,
  useNodeRegistryVersion,
} from "../lib/node-registry.ts";
import {
  canvasBoundsBetween,
  canvasBoundsIntersect,
  canvasIncidentConnections,
  canvasNodeBounds,
  canvasSubtreeIDs,
  createVisibleConnectionSelector,
} from "@glowloom/canvas";
import {
  type CanvasNodeDragSession,
  applyCanvasDragPositions,
} from "@glowloom/canvas";
import { useWorkspacePlugin } from "../hooks/use-workspace-plugin";
import { usePluginHost } from "../hooks/use-plugin-host.tsx";
import { uploadImage } from "@/components/canvas/runtime/lib/media/image-storage";

import {
  defaultConfig,
  useEffectiveConfig,
} from "@/components/canvas/runtime/store/use-config-store";
import { useThemeStore } from "@/components/canvas/runtime/store/use-theme-store";
import {
  CanvasNodeType,
  type CanvasConnection,
  type CanvasNodeData,
  type CanvasNodeTypeId,
  type ConnectionHandle,
  type ContextMenuState,
  type Position,
  type SelectionBox,
  type ViewportTransform,
} from "../types/canvas.ts";
import { snapshotCanvasConnectionSelection } from "../lib/canvas-connection-selection.ts";
import { canvasId as nanoid } from "../lib/canvas-id.ts";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

type ConnectionDropTarget = {
  nodeId: string | null;
  isNearNode: boolean;
  error?: unknown;
  attraction?: number;
};

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;
// Stable empty reference array prevents `... || []` from invalidating CanvasNode's React.memo on every render.
const EMPTY_REFERENCES: CanvasResourceReference[] = [];
const NO_HANDLES = { input: false, output: false };
const INPUT_ONLY = { input: true, output: false };
const OUTPUT_ONLY = { input: false, output: true };
const BOTH_HANDLES = { input: true, output: true };

function connectionHandlesFor(node: CanvasNodeData) {
  const { input, output } = canvasConnectionHandles(node.type);
  if (input && !isFixedCanvasMedia(node))
    return output ? BOTH_HANDLES : INPUT_ONLY;
  return output ? OUTPUT_ONLY : NO_HANDLES;
}
const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;
const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const CANVAS_ADMISSION_RETRY_MESSAGE = "画布暂时无法接收修改，请稍后重试";

const subscribeToMount = () => () => {};

// A buttonless move/capture loss can race the final mouse release. Only a
// genuinely missing pointerup uses this timeout. Normal drops never wait.
const MISSING_NODE_RELEASE_MS = 120;

type CanvasPointerCapture = { pointerID: number; target: Element };
type CanvasConnectionDrag = CanvasPointerCapture & {
  start: ConnectionGesture;
  initialConnectionId: string | null;
};
type CanvasNodeResizeGesture = CanvasPointerCapture & {
  nodeId: string;
  nodeType: CanvasNodeTypeId;
  handle: CanvasResizeHandle;
  start: Position;
  initial: CanvasResizeRect;
  ratio?: number;
  preview: CanvasResizeRect;
  frame: number | null;
  writeBase?: CanvasWriteBaseline;
};

function releaseCanvasPointer({ pointerID, target }: CanvasPointerCapture) {
  if (target.hasPointerCapture?.(pointerID))
    target.releasePointerCapture(pointerID);
}

function isConnectionDropSurface(
  viewport: HTMLDivElement | null,
  x: number,
  y: number,
) {
  if (!viewport) return false;
  const { left, right, top, bottom } = viewport.getBoundingClientRect();
  if (x < left || x > right || y < top || y > bottom) return false;
  // Captured pointer events still report the originating port as their target.
  const hit = viewport.ownerDocument.elementFromPoint?.(x, y);
  return (
    !hit ||
    (viewport.contains(hit) &&
      (!!hit.closest("[data-canvas-connection-handle]") ||
        !hit.closest(
          '[data-canvas-no-pan], button, input, textarea, select, a, [contenteditable="true"], [role="menu"], [role="dialog"]',
        )))
  );
}

function resolveNodeResize(
  gesture: CanvasNodeResizeGesture,
  point: Position,
): CanvasResizeRect {
  const dx = point.x - gesture.start.x;
  const dy = point.y - gesture.start.y;
  if (!dx && !dy) return gesture.initial;
  return resizeCanvasNode(
    gesture.initial,
    gesture.handle,
    dx,
    dy,
    gesture.ratio,
  );
}

function nodeMatchesResize(
  node: CanvasNodeData,
  gesture: CanvasNodeResizeGesture,
) {
  return (
    node.id === gesture.nodeId &&
    node.type === gesture.nodeType &&
    nodeHasResizeGeometry(node, gesture.initial) &&
    Object.is(getNodeResizeRatio(node), gesture.ratio)
  );
}

export default function CanvasPage({
  documentIntegration,
}: {
  documentIntegration: CanvasDocumentIntegration;
}) {
  const mounted = useSyncExternalStore(
    subscribeToMount,
    () => true,
    () => false,
  );

  const owner =
    documentIntegration.viewStateKey ??
    documentIntegration.mediaContext?.canvasId ??
    documentIntegration.projectId;
  // Preserve only the dock layout on an in-place document switch. A saved
  // view takes precedence. Node references, history and plugins start fresh.
  const [dock, setDock] = useState<{
    owner: typeof owner;
    panel?: CanvasViewState["panel"];
  }>({ owner });
  if (dock.owner !== owner) {
    const { width, tab, panelOpen } = useCanvasSidePanelStore.getState();
    setDock({ owner, panel: { width, tab, open: panelOpen } });
  }
  if (!mounted) return <CanvasRefreshShell />;

  return (
    <CanvasWorkspace
      key={owner}
      initialPanel={dock.panel}
      documentIntegration={documentIntegration}
    />
  );
}

function PresenceLayer({
  render,
  size,
  nodes,
  navigate,
}: {
  render: NonNullable<CanvasDocumentIntegration["presenceOverlay"]>;
  size: { width: number; height: number };
  nodes: ReadonlyMap<string, CanvasNodeData>;
  navigate: (next: ViewportTransform) => boolean;
}) {
  const viewport = useValue((editor) => editor.getCamera());
  return render(
    canvasViewBounds(viewport, size, 0),
    viewport.k,
    nodes,
    navigate,
  );
}

function CharacterStudioLayer({
  render,
  onCreate,
  onClose,
}: {
  render: NonNullable<CanvasDocumentIntegration["renderCharacterStudio"]>;
  onCreate: (request: LibraryCreation) => boolean;
  onClose: () => void;
}) {
  return render(onCreate, onClose);
}

function CanvasWorkspace({
  documentIntegration,
  initialPanel,
}: {
  initialPanel?: CanvasViewState["panel"];
  documentIntegration: CanvasDocumentIntegration;
}) {
  const isMobile = useIsMobile();
  const [initialDocument] = useState(() => documentIntegration.initialState);
  const { message } = useAppFeedback();
  const warn = message.warning;

  // Subscribe to the registry version so plugin registration changes rerender the canvas.
  const nodeRegistryVersion = useNodeRegistryVersion((state) => state.version);
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneController = useRef<CanvasSceneController | null>(null);

  const nodeDragRef = useRef<
    | (CanvasPointerCapture & {
        awaitingMousePress: boolean;
        repeatedPress?: boolean;
        releaseTimer?: number;
        session: CanvasNodeDragSession<CanvasNodeData>;
        writeBase?: CanvasWriteBaseline;
      })
    | null
  >(null);
  const nodeResizeRef = useRef<CanvasNodeResizeGesture | null>(null);
  const resizedNodeIds = useRef(new Set<string>());
  const pendingWriteBase = useRef<CanvasWriteBaseline | undefined>(undefined);
  const publishedMove = useRef<{
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
  } | null>(null);
  const [nodeResizePreview, setNodeResizePreview] = useState<{
    nodeId: string;
    rect: CanvasResizeRect;
  } | null>(null);
  const isNodeResizing = nodeResizePreview !== null;
  const releasedDragSessionRef =
    useRef<CanvasNodeDragSession<CanvasNodeData> | null>(null);

  const effectiveConfig = useEffectiveConfig();
  const [assetNavigationSlot, setAssetNavigationSlot] =
    useState<HTMLDivElement | null>(null);
  const theme = canvasThemes[useThemeStore((state) => state.theme)];
  const [model] = useState(() =>
    CanvasSession.bindDocument({
      nodes: initialDocument.nodes,
      connections: initialDocument.connections,
    }),
  );
  const currentGraph = model.read as () => CanvasGraphResult;
  const { nodes, connections } = useSyncExternalStore(
    model.store.subscribe,
    currentGraph,
    currentGraph,
  );
  const selectHistory = useShallow((store: CanvasSession) => {
    const { tool, selection, canUndo, canRedo } = store.getSnapshot();
    return { tool, selection, canUndo, canRedo };
  });
  const readHistory = () => selectHistory(model.store);
  const historyState = useSyncExternalStore(
    model.store.subscribe,
    readHistory,
    readHistory,
  );
  const canvasTool = historyState.tool;
  const setNodesState = useCallback(
    (next: SetStateAction<CanvasNodeData[]>) => {
      const current = currentGraph();
      const value = typeof next === "function" ? next(current.nodes) : next;
      model.project({ ...current, nodes: value }, "preview");
    },
    [model, currentGraph],
  );
  const integrationRef = useRef(documentIntegration);
  useLayoutEffect(() => {
    integrationRef.current = documentIntegration;
  }, [documentIntegration]);
  const admitGraph = useCallback(
    (nextNodes: CanvasNodeData[], nextConnections: CanvasConnection[]) => {
      const integration = integrationRef.current;
      if (integration.frozen && !integration.openingMove) return false;
      return (
        integration.admit?.({
          ...integration.initialState,
          nodes: nextNodes,
          connections: nextConnections,
        }) ?? true
      );
    },
    [],
  );
  const setNodes = useCallback(
    (
      next: SetStateAction<CanvasNodeData[]>,
      writeBase?: CanvasWriteBaseline,
    ) => {
      const value =
        typeof next === "function" ? next(currentGraph().nodes) : next;
      if (!admitGraph(value, currentGraph().connections)) {
        const issue = canvasCapacityIssue(
          value.length,
          currentGraph().connections.length,
        );
        if (issue) warn(issue);
        return false;
      }
      if (
        writeBase !== undefined &&
        (pendingWriteBase.current === undefined ||
          (writeBase.epoch === pendingWriteBase.current.epoch &&
            BigInt(writeBase.commitSeq) <
              BigInt(pendingWriteBase.current.commitSeq)))
      )
        pendingWriteBase.current = writeBase;
      model.project(
        { nodes: value, connections: currentGraph().connections },
        "edit",
      );
      return true;
    },
    [admitGraph, warn, model, currentGraph],
  );
  const setConnections: Dispatch<SetStateAction<CanvasConnection[]>> =
    useCallback(
      (next) => {
        const value =
          typeof next === "function" ? next(currentGraph().connections) : next;
        if (!admitGraph(currentGraph().nodes, value)) {
          const issue = canvasCapacityIssue(
            currentGraph().nodes.length,
            value.length,
          );
          if (issue) warn(issue);
          return;
        }
        model.project(
          { nodes: currentGraph().nodes, connections: value },
          "edit",
        );
      },
      [admitGraph, warn, model, currentGraph],
    );
  const selectedNodeIdsState = useMemo(
    () => new Set(historyState.selection),
    [historyState.selection],
  );
  const setSelectedNodeIds = useCallback(
    (next: SetStateAction<Set<string>>) => {
      const ids =
        typeof next === "function"
          ? next(new Set(model.store.getSnapshot().selection))
          : next;
      model.store.transact([], { selection: [...ids] });
    },
    [model],
  );
  const [selectLayout] = useState(createCanvasLayoutSelector);
  const spatialIndex = useMemo(
    () => selectLayout(nodes),
    [selectLayout, nodes],
  );
  const layoutRef = useRef(spatialIndex);
  useLayoutEffect(() => {
    layoutRef.current = spatialIndex;
  }, [spatialIndex]);
  const {
    nodeById,
    displayNames,
    nodeOrder,
    hiddenContainerMembers,
    groupChildCountById,
  } = spatialIndex;
  const selectedNodeIds = useMemo(
    () => visibleContainerSelection(nodes, selectedNodeIdsState, nodeById),
    [nodes, selectedNodeIdsState, nodeById],
  );
  const selectedNodes = useMemo(() => {
    if (selectedNodeIds.size === 0) return [];
    if (selectedNodeIds.size === 1) {
      const node = nodeById.get(selectedNodeIds.values().next().value!);
      return node ? [node] : [];
    }
    return nodes.filter((node) => selectedNodeIds.has(node.id));
  }, [nodes, selectedNodeIds, nodeById]);
  const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
  const assistantCoversCanvas =
    isMobile && Boolean(documentIntegration?.assistantOpen);
  if (assistantCoversCanvas && dialogNodeId) setDialogNodeId(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [assetLimit, setAssetLimit] = useState(() => assetPanelLimit(Infinity));
  const compactCreation = isMobile || compactCreationMenu(size);
  const hasCreationRail =
    !compactCreation && !documentIntegration?.assistantPanelID;
  const panelPadding = useMemo(
    () => generatorInsets(size.width, hasCreationRail),
    [size.width, hasCreationRail],
  );
  const [viewportLayer, setViewportLayer] = useState<HTMLElement | null>(null);
  const [panelPortal, setPanelPortal] = useState<HTMLDivElement | null>(null);
  const savedPanelNode = dialogNodeId ? nodeById.get(dialogNodeId) : undefined;
  const framedPanel = useRef("");
  const canFramePanel =
    !isMobile &&
    !documentIntegration?.frozen &&
    !!documentIntegration?.renderGenerationPanel;
  const {
    view,
    updateView,
    setViewport,
    frameBatch,
    previewViewport,
    backgroundError,
    retryBackground,
  } = useCanvasViewState({
    initialPanel,
    key: documentIntegration?.viewStateKey,
    initial: initialDocument,
    opening: documentIntegration?.opening,
    size,
    hasRail: hasCreationRail,
    nodeById,
    generator:
      canFramePanel && savedPanelNode && !isFixedCanvasMedia(savedPanelNode)
        ? savedPanelNode
        : undefined,
    focus: selectedNodes.length === 1 ? selectedNodes[0] : undefined,
  });

  // A dock that no longer fits must not turn into an unsolicited modal over the assistant.
  useLayoutEffect(() => {
    if (isMobile || !assetLimit)
      useCanvasSidePanelStore.getState().closePanel();
  }, [isMobile, assetLimit]);
  const {
    viewport,
    backgroundMode,
    showImageInfo,
    showConnections,
    snapToGrid,
    miniMap: isMiniMapOpen,
  } = view;
  const setBackgroundMode = (backgroundMode: CanvasBackgroundMode) =>
    updateView({ backgroundMode });
  const setShowImageInfo = (showImageInfo: boolean) =>
    updateView({ showImageInfo });
  const toggleConnections = useCallback(
    () => updateView({ showConnections: !showConnections }),
    [showConnections, updateView],
  );
  const toggleSnap = useCallback(
    () => updateView({ snapToGrid: !snapToGrid }),
    [snapToGrid, updateView],
  );
  const toggleMiniMap = useCallback(
    () => updateView({ miniMap: !isMiniMapOpen }),
    [isMiniMapOpen, updateView],
  );

  const [selectedConnectionId, setSelectedConnectionId] = useState<
    string | null
  >(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [connectingParams, setConnectingParams] =
    useState<ConnectionHandle | null>(null);
  const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<
    string | null
  >(null);
  const [connectionSourceNodeIds, setConnectionSourceNodeIds] = useState<
    string[]
  >([]);
  const connectionSourceNodeIdsRef = useRef<string[]>([]);
  const [connectionTargetAttraction, setConnectionTargetAttraction] =
    useState(1);
  const connectionPreviewCacheRef = useRef<{
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    audioPreview?: CanvasDocumentIntegration["audioConnections"];
    sourceKey: string;
    results: Map<string, { error?: unknown }>;
  } | null>(null);
  const [documentConnection, setDocumentConnection] =
    useState<CanvasContract.CanvasDocumentConnectionDTO | null>(null);
  const [pendingConnectionCreate, setPendingConnectionCreate] =
    useState<PendingConnectionCreate | null>(null);
  const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
  const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
  const selectionBounds =
    selectionBox &&
    canvasBoundsBetween(
      { x: selectionBox.startWorldX, y: selectionBox.startWorldY },
      { x: selectionBox.currentWorldX, y: selectionBox.currentWorldY },
    );
  const assetPanelOwner =
    documentIntegration.viewStateKey ??
    documentIntegration.mediaContext?.canvasId ??
    documentIntegration.projectId;
  const [assetReference, setAssetReference] = useState<{
    owner: typeof assetPanelOwner;
    nodeId: string;
  } | null>(null);
  if (assetReference && assetReference.owner !== assetPanelOwner)
    setAssetReference(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(
    null,
  );
  const snapToGridRef = useRef(snapToGrid);
  useLayoutEffect(() => {
    snapToGridRef.current = snapToGrid;
  }, [snapToGrid]);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetUploadOpen, setAssetUploadOpen] = useState(false);
  const restorePickerFocus = useRef(false);
  const assetInsertPosition = useRef<Position | undefined>(undefined);
  const [assetTarget, setAssetTarget] = useState<
    CanvasAssetTarget | undefined
  >();
  const [sourceFile, setSourceFile] = useState<File>();
  const [sourceFiles, setSourceFiles] = useState<File[]>([]);
  const downloadAbort = useTransferAbort();

  const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
  if (!dialogNodeId && nodeImageSettingsOpen) setNodeImageSettingsOpen(false);
  const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
  const [imageDerivation, setImageDerivation] = useState<{
    kind: CanvasImageDerivationKind;
    nodeId: string;
  } | null>(null);
  const [superResolveNodeId, setSuperResolveNodeId] = useState<string | null>(
    null,
  );
  const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
  const [previewImageId, setPreviewImageId] = useState<string | null>(null);

  const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(
    new Set(),
  );
  const [draggingNodeIds, setDraggingNodeIds] =
    useState<ReadonlySet<string> | null>(null);
  const isNodeDragging = draggingNodeIds !== null;
  // Pointer ownership starts on press. Keep controls mounted until actual movement.
  const [movingNodes, setMovingNodes] = useState(false);
  const [viewportMoving, setViewportMoving] = useState(false);
  const [composing, setComposing] = useState(false);
  const composingElement = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // Removing the active editor can omit compositionend. A remote deletion
    // already preserves its draft; the detached DOM must not freeze new edits.
    if (composing && composingElement.current?.isConnected === false) {
      composingElement.current = null;
      setComposing(false);
    }
  }, [composing, nodes, dialogNodeId]);
  const pressedCanvasPointers = useRef(new Set<number>());
  // Paint the selected outline at press time, but don't mount a text editor,
  // action bar and handles just to tear them down on the first drag frame.
  // Controls already under the pointer must keep focus and pointer capture.
  const [selectionBeforePress, setSelectionBeforePress] =
    useState<ReadonlySet<string> | null>(null);
  const pointerActive = selectionBeforePress !== null;
  const deferNodeTools =
    pointerActive &&
    selectedNodes.length === 1 &&
    !selectionBeforePress.has(selectedNodes[0].id);
  const releasePressedPointer = useCallback((pointerID: number) => {
    const pressed = pressedCanvasPointers.current;
    if (pressed.delete(pointerID) && pressed.size === 0)
      setSelectionBeforePress(null);
  }, []);
  const measureMedia = useCanvasMediaSize(
    nodes,
    !documentIntegration?.frozen &&
      !isNodeDragging &&
      !pointerActive &&
      !composing,
    setNodes,
    nodeOrder,
    documentIntegration?.mediaFit,
  );
  const savedViewport = initialDocument.viewport;
  const incomingDocument = documentIntegration.initialState;
  const receivedDocument = useRef(incomingDocument);
  const applyingRemote = useRef<CanvasRemoteApplication | undefined>(undefined);
  useLayoutEffect(() => {
    if (receivedDocument.current === incomingDocument) return;
    receivedDocument.current = incomingDocument;
    const replacement = {
      ...incomingDocument,
      nodes: retainCanvasMediaPreviews(
        currentGraph().nodes,
        incomingDocument.nodes,
      ),
    };
    applyingRemote.current = {
      ...replacement,
      previous: {
        nodes: currentGraph().nodes,
        connections: currentGraph().connections,
      },
    };
    model.project(
      { nodes: replacement.nodes, connections: incomingDocument.connections },
      "remote",
    );
  }, [currentGraph, incomingDocument, model]);
  useEffect(() => {
    const released = publishedMove.current;
    publishedMove.current = null;
    if (applyingRemote.current) {
      const disposition = classifyCanvasRemoteApplication(
        applyingRemote.current,
        { nodes, connections },
      );
      if (disposition === "waiting") return;
      applyingRemote.current = undefined;
      if (disposition === "echo") return;
    }
    const integration = integrationRef.current;
    if (isNodeDragging || !integration) return;
    if (released?.nodes === nodes && released.connections === connections)
      return;
    const state = {
      nodes,
      connections,
      backgroundMode: initialDocument.backgroundMode,
      showImageInfo: initialDocument.showImageInfo,
      viewport: savedViewport,
    };
    const stable = !composing && !pointerActive;
    const writeBase = pendingWriteBase.current;
    if (stable) pendingWriteBase.current = undefined;
    if (resizedNodeIds.current.size) {
      const resizing = [...resizedNodeIds.current];
      if (stable) resizedNodeIds.current.clear();
      integration.onChange(state, stable, resizing, writeBase);
    } else integration.onChange(state, stable, undefined, writeBase);
  }, [
    nodes,
    connections,
    initialDocument.backgroundMode,
    initialDocument.showImageInfo,
    savedViewport,
    composing,
    isNodeDragging,
    pointerActive,
  ]);
  const [stackGalleryID, setStackGalleryID] = useState<string | null>(null);
  const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(
    null,
  );
  const [referencePickerNodeId, setReferencePickerNodeId] = useState<
    string | null
  >(null);

  const nodesRef = useRef(nodes);
  const connectionsRef = useRef(connections);
  const updateDocumentConnection = useCallback(
    (edge: CanvasContract.CanvasDocumentConnectionDTO) => {
      if (integrationRef.current?.frozen) return;
      try {
        const current = connectionsRef.current;
        if (!current.some((item) => item.id === edge.id))
          throw new Error("连接已不存在");
        validateCanvasConnection(
          edge,
          current.flatMap((item) =>
            item.id !== edge.id && item.documentData ? [item.documentData] : [],
          ),
        );
        const next = current.map((item) =>
          item.id === edge.id ? { ...item, documentData: edge } : item,
        );
        connectionsRef.current = next;
        setConnections(next);
        setDocumentConnection(null);
      } catch (error) {
        notifyError(error, "无法调整引用");
      }
    },
    [setConnections],
  );
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  const viewportRef = useRef(viewport);
  const focusAnimRef = useRef<number | null>(null);
  const connectingParamsRef = useRef(connectingParams);
  const viewportPointerOwner = useRef(false);
  const connectionDragRef = useRef<CanvasConnectionDrag | null>(null);
  const [connectionDragging, setConnectionDragging] = useState(false);
  const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
  const selectionGestureRef = useRef<
    | (CanvasPointerCapture & {
        box: SelectionBox;
        initialConnectionID: string | null;
      })
    | null
  >(null);
  const hasActiveGraphEdit = useCallback(
    () =>
      !!(
        nodeDragRef.current ||
        nodeResizeRef.current ||
        connectionDragRef.current
      ),
    [],
  );
  const hasGraphGesture = useCallback(
    () => hasActiveGraphEdit() || !!selectionGestureRef.current,
    [hasActiveGraphEdit],
  );
  const {
    clearPressClick,
    finishPressClick,
    ignorePressClick,
    isPressRejected,
    onClickCapture,
    onContextMenuCapture,
    onDoubleClickCapture,
    wasClickRejected,
  } = useCanvasGestureClicks(hasGraphGesture);
  const endSelectionBox = useCallback((keepCapture = false) => {
    const gesture = selectionGestureRef.current;
    if (!gesture) return null;
    selectionGestureRef.current = null;
    setSelectionBox(null);
    if (!keepCapture) releaseCanvasPointer(gesture);
    return gesture;
  }, []);
  const cancelSelectionBox = useCallback(
    ({ ignoreNativeClick = true, keepCapture = false } = {}) => {
      const gesture = endSelectionBox(keepCapture);
      if (!gesture) return false;
      if (ignoreNativeClick)
        ignorePressClick(gesture.pointerID, gesture.target);
      setSelectedNodeIds(new Set(gesture.box.initialSelectedNodeIds));
      setSelectedConnectionId(gesture.initialConnectionID);
      return true;
    },
    [endSelectionBox, ignorePressClick, setSelectedNodeIds],
  );
  const claimViewportPinch = useCallback<CanvasViewportInput["claimPinch"]>(
    (target, first, second, from) => {
      if (
        hasActiveGraphEdit() ||
        (from === "candidate" && isPressRejected(first.id))
      )
        return false;
      const box = selectionGestureRef.current;
      if (box) {
        if (box.pointerID !== first.id || box.target !== target) return false;
        cancelSelectionBox({ keepCapture: true, ignoreNativeClick: false });
      }
      ignorePressClick(first.id, target, first.origin);
      ignorePressClick(second.id, target, second.origin);
      return true;
    },
    [cancelSelectionBox, ignorePressClick, hasActiveGraphEdit, isPressRejected],
  );
  const pendingConnectionCreateRef = useRef(pendingConnectionCreate);
  const applyGraph = useCallback(
    (
      result: CanvasGraphResult,
      admit: (candidate: CanvasGraphResult) => boolean,
    ) => {
      const accepted = commitCanvasGraphResult(result, admit, (candidate) => {
        nodesRef.current = candidate.nodes;
        connectionsRef.current = candidate.connections;
        model.project(candidate, "edit");
      });
      if (!accepted)
        warn(
          canvasCapacityIssue(result.nodes.length, result.connections.length) ??
            CANVAS_ADMISSION_RETRY_MESSAGE,
        );
      return accepted;
    },
    [warn, model],
  );
  const applyConnectionGraph = useCallback(
    (result: CanvasGraphResult) =>
      applyGraph(result, (candidate) =>
        admitCanvasConnectionGraph(integrationRef.current, candidate),
      ),
    [applyGraph],
  );
  const applyNodeGraph = useCallback(
    (result: CanvasGraphResult) =>
      applyGraph(result, (candidate) =>
        admitGraph(candidate.nodes, candidate.connections),
      ),
    [admitGraph, applyGraph],
  );
  const appendGraph = useCallback(
    (added: CanvasGraphResult) =>
      applyNodeGraph({
        nodes: [...currentGraph().nodes, ...added.nodes],
        connections: added.connections.length
          ? [...currentGraph().connections, ...added.connections]
          : currentGraph().connections,
      }),
    [applyNodeGraph, currentGraph],
  );

  useLayoutEffect(() => {
    nodesRef.current = nodes;
    connectionsRef.current = connections;
    selectedNodeIdsRef.current = selectedNodeIds;
    if (!viewportPointerOwner.current) viewportRef.current = viewport;
    connectingParamsRef.current = connectingParams;
    connectionTargetNodeIdRef.current = connectionTargetNodeId;
    pendingConnectionCreateRef.current = pendingConnectionCreate;
  }, [
    nodes,
    connections,
    selectedNodeIds,
    viewport,
    connectingParams,
    connectionTargetNodeId,
    pendingConnectionCreate,
  ]);

  // Mounting the canvas from the library must use the measured viewport on
  // its first paint, before any restored camera or selection becomes visible.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const host = el.closest<HTMLElement>("[data-canvas-workspace]");
    let last = el.getBoundingClientRect();
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (
        focusAnimRef.current &&
        (rect.width !== last.width || rect.height !== last.height)
      ) {
        cancelAnimationFrame(focusAnimRef.current);
        focusAnimRef.current = null;
      }
      last = rect;
      setSize((previous) =>
        previous.width === rect.width && previous.height === rect.height
          ? previous
          : { width: rect.width, height: rect.height },
      );
      if (host?.clientWidth) setAssetLimit(assetPanelLimit(host.clientWidth));
    };

    updateSize();
    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(el);
    if (host) resizeObserver.observe(host);
    return () => resizeObserver.disconnect();
  }, []);

  const screenToCanvas = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const currentViewport = viewportRef.current;
    const localX = clientX - (rect?.left || 0);
    const localY = clientY - (rect?.top || 0);

    return canvasPoint({ x: localX, y: localY }, currentViewport);
  }, []);

  const getCanvasCenter = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    return screenToCanvas(
      (rect?.left || 0) + (rect?.width || size.width) / 2,
      (rect?.top || 0) + (rect?.height || size.height) / 2,
    );
  }, [screenToCanvas, size.height, size.width]);

  const revealCreatedNodes = useCallback(
    (added: CanvasNodeData[]) => {
      const view = viewportRef.current;
      const frame = canvasFrame(size, hasCreationRail);
      const clipped = added.some(
        ({ position, width, height }) =>
          position.x * view.k + view.x < frame.leftInset ||
          position.y * view.k + view.y < frame.topInset ||
          (position.x + width) * view.k + view.x >
            frame.leftInset + frame.width ||
          (position.y + height) * view.k + view.y >
            frame.topInset + frame.height,
      );
      if (clipped)
        setViewport(
          fitCanvasNodes(added, size, hasCreationRail, Math.min(1, view.k)),
        );
    },
    [hasCreationRail, setViewport, size],
  );

  const setConnecting = useCallback((next: ConnectionHandle | null) => {
    connectingParamsRef.current = next;
    setConnectingParams(next);
    setConnectionDragging(false);
    if (!next) {
      const drag = connectionDragRef.current;
      if (drag) {
        connectionDragRef.current = null;
        releaseCanvasPointer(drag);
        setSelectedConnectionId(drag.initialConnectionId);
      }
      connectionSourceNodeIdsRef.current = [];
      setConnectionSourceNodeIds([]);
      connectionPreviewCacheRef.current = null;
      connectionTargetNodeIdRef.current = null;
      setConnectionTargetNodeId(null);
    }
  }, []);

  const cancelConnectionDrag = useCallback(
    (ignoreNativeClick = true) => {
      const drag = connectionDragRef.current;
      if (!drag) return false;
      if (ignoreNativeClick) ignorePressClick(drag.pointerID, drag.target);
      setConnecting(null);
      return true;
    },
    [ignorePressClick, setConnecting],
  );

  useLayoutEffect(() => {
    const drag = connectionDragRef.current;
    if (
      drag &&
      (documentIntegration?.frozen ||
        referencePickerNodeId ||
        !drag.target.isConnected ||
        connectionSourceNodeIdsRef.current.some(
          (id) => !nodes.some((node) => node.id === id),
        ))
    )
      cancelConnectionDrag();
  }, [
    cancelConnectionDrag,
    documentIntegration?.frozen,
    nodes,
    referencePickerNodeId,
  ]);

  const connectDocumentNodes = useCallback(
    (fromNodeId: string, toNodeId: string, currentNodes = nodesRef.current) => {
      if (integrationRef.current?.frozen) return false;
      try {
        const result = connectCanvasDocument(
          {
            nodes: currentNodes,
            connections: connectionsRef.current,
            backgroundMode,
            showImageInfo,
            viewport: viewportRef.current,
          },
          fromNodeId,
          toNodeId,
        );
        return applyConnectionGraph(result);
      } catch (error) {
        notifyError(error, "无法关联节点");
        return false;
      }
    },
    [applyConnectionGraph, backgroundMode, showImageInfo],
  );

  const connectDomainNodes = useCallback(
    (
      sourceNodeIds: string[],
      targetNodeId?: string,
      newTarget?: CanvasNodeData,
      newSources?: CanvasNodeData[],
    ) => {
      const targetType =
        newTarget?.type ??
        nodesRef.current.find((node) => node.id === targetNodeId)?.type;
      const connect =
        targetType === "audio"
          ? integrationRef.current?.audioConnections?.connect
          : integrationRef.current?.connectDomain;
      if (!connect) {
        warn("当前画布暂不支持此连接");
        return;
      }
      setPendingConnectionCreate(null);
      setConnecting(null);
      void connect({
        sourceNodeIds: [...sourceNodeIds],
        targetNodeId,
        newTarget,
        newSources,
      })
        .then((id) => {
          setSelectedNodeIds(new Set([id]));
          setSelectedConnectionId(null);
          document
            .querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)
            ?.focus({ preventScroll: true });
        })
        .catch((error) => notifyError(error, "无法添加素材，请重试"));
    },
    [setConnecting, warn, setSelectedNodeIds],
  );

  const connectNodes = useCallback(
    (current: ConnectionHandle, targetNodeId: string) => {
      if (current.nodeId === targetNodeId) return;
      if (integrationRef.current) {
        const { fromNodeId, toNodeId } = canvasConnectionDirection(
          current,
          targetNodeId,
        );
        if (
          isCanvasDomainTarget(
            nodesRef.current.find((node) => node.id === toNodeId)?.type ?? "",
          ) ||
          (nodesRef.current.find((node) => node.id === toNodeId)?.type ===
            "audio" &&
            !!integrationRef.current?.audioConnections)
        )
          connectDomainNodes([fromNodeId], toNodeId);
        else if (connectDocumentNodes(fromNodeId, toNodeId)) {
          setSelectedNodeIds(new Set([toNodeId]));
          if (!isMobile) setDialogNodeId(toNodeId);
        }
        setContextMenu(null);
        return;
      }
      const connection = normalizeConnection(
        current.nodeId,
        targetNodeId,
        nodesRef.current,
        current.handleType,
      );
      if (!connection) {
        warn("配置节点之间不能连接");
        return;
      }
      const { fromNodeId, toNodeId } = connection;
      const exists = connectionsRef.current.some(
        (conn) => conn.fromNodeId === fromNodeId && conn.toNodeId === toNodeId,
      );
      if (!exists) {
        setConnections((prev) => [
          ...prev,
          { id: crypto.randomUUID(), fromNodeId, toNodeId },
        ]);
      }
      setContextMenu(null);
    },
    [
      connectDomainNodes,
      connectDocumentNodes,
      setSelectedNodeIds,
      isMobile,
      warn,
      setConnections,
    ],
  );

  const createConnectedNode = useCallback(
    (type: CanvasNodeTypeId, pending: PendingConnectionCreate) => {
      const metadata =
        type === CanvasNodeType.Config
          ? {
              model: effectiveConfig.imageModel || effectiveConfig.model,
              size: effectiveConfig.size,
              count: getGenerationCount(
                effectiveConfig.canvasImageCount || effectiveConfig.count,
              ),
            }
          : undefined;
      const sources = nodesRef.current.filter((node) =>
        (pending.sourceNodeIds ?? [pending.connection.nodeId]).includes(
          node.id,
        ),
      );
      const bounds = sources.length ? nodeBounds(sources) : undefined;
      const placementSource =
        sources.length > 1 && bounds
          ? {
              ...sources[0],
              position: { x: bounds.left, y: bounds.top },
              width: bounds.right - bounds.left,
              height: bounds.bottom - bounds.top,
            }
          : sources[0];
      const newNode = createCanvasNode(
        type,
        connectedNodeCenter(
          type,
          pending,
          placementSource,
          currentGraph().nodes,
        ),
        metadata,
        nodesRef.current,
      );
      if (integrationRef.current?.audioConnections) {
        const audio = integrationRef.current.audioConnections;
        try {
          if (type === "audio" && pending.connection.handleType === "source") {
            const draft = audio.preview(sources);
            const configured = {
              ...newNode,
              serviceData: {
                ...newNode.serviceData,
                config: {
                  ...newNode.serviceData?.config,
                  draft: { composer: canvasAudioComposerForPersistence(draft) },
                },
              },
            };
            connectDomainNodes(
              pending.sourceNodeIds ?? [pending.connection.nodeId],
              undefined,
              configured,
            );
            return;
          }
          const target = nodesRef.current.find(
            (node) => node.id === pending.connection.nodeId,
          );
          if (
            pending.connection.handleType === "target" &&
            target?.type === "audio"
          ) {
            audio.preview([newNode], target);
            connectDomainNodes([newNode.id], target.id, undefined, [newNode]);
            return;
          }
        } catch (error) {
          notifyError(error, "当前音频模型不支持此连接");
          return;
        }
      }
      if (
        isCanvasDomainTarget(type) &&
        pending.connection.handleType === "source"
      ) {
        connectDomainNodes(
          pending.sourceNodeIds ?? [pending.connection.nodeId],
          undefined,
          newNode,
        );
        return;
      }
      const connection = integrationRef.current
        ? canvasConnectionDirection(pending.connection, newNode.id)
        : normalizeConnection(
            pending.connection.nodeId,
            newNode.id,
            [...nodesRef.current, newNode],
            pending.connection.handleType,
          );
      if (!connection) {
        message.warning("配置节点之间不能连接");
        return;
      }
      if (integrationRef.current) {
        if (integrationRef.current.frozen) return;
        if (pending.sourceNodeIds) {
          try {
            const result = connectCanvasDocumentSources(
              {
                nodes: [...nodesRef.current, newNode],
                connections: connectionsRef.current,
                backgroundMode,
                showImageInfo,
                viewport: viewportRef.current,
              },
              pending.sourceNodeIds,
              newNode.id,
            );
            if (!applyConnectionGraph(result)) return;
          } catch (error) {
            notifyError(error, "无法关联选中节点");
            setPendingConnectionCreate(null);
            setConnecting(null);
            return;
          }
        } else if (
          !connectDocumentNodes(connection.fromNodeId, connection.toNodeId, [
            ...nodesRef.current,
            newNode,
          ])
        ) {
          setPendingConnectionCreate(null);
          setConnecting(null);
          return;
        }
      } else {
        if (
          !appendGraph({
            nodes: [newNode],
            connections: [{ id: nanoid(), ...connection }],
          })
        )
          return;
      }
      setSelectedNodeIds(new Set([newNode.id]));
      setSelectedConnectionId(null);
      setDialogNodeId(newNode.id);
      setPendingConnectionCreate(null);
      setConnecting(null);
      return newNode.id;
    },
    [
      effectiveConfig.imageModel,
      effectiveConfig.model,
      effectiveConfig.size,
      effectiveConfig.canvasImageCount,
      effectiveConfig.count,
      currentGraph,
      setSelectedNodeIds,
      setConnecting,
      connectDomainNodes,
      message,
      connectDocumentNodes,
      backgroundMode,
      showImageInfo,
      applyConnectionGraph,
      appendGraph,
    ],
  );

  const cancelPendingConnectionCreate = useCallback(() => {
    setPendingConnectionCreate(null);
    setConnecting(null);
  }, [setConnecting]);

  const openConnectionCreate = useCallback(
    (
      connection: ConnectionHandle,
      position: Position,
      placement?: PendingConnectionCreate["placement"],
    ) => {
      const sourceIds = connectionSourceNodeIdsRef.current;
      setPendingConnectionCreate({
        connection,
        position,
        placement,
        sourceNodeIds: sourceIds.length > 1 ? [...sourceIds] : undefined,
      });
    },
    [],
  );

  const getConnectionDropTarget = useCallback(
    (
      clientX: number,
      clientY: number,
      current: ConnectionHandle,
    ): ConnectionDropTarget => {
      const world = screenToCanvas(clientX, clientY);
      const scale = Math.max(viewportRef.current.k, 0.05);
      const padding = CONNECTION_NODE_HIT_PADDING / scale;
      const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
      let isNearNode = false;
      let bestNodeId: string | null = null;
      let bestPriority = Number.POSITIVE_INFINITY;
      let rejection: unknown;
      let attraction = 1;
      const sourceIds = connectionSourceNodeIdsRef.current;
      const sourceKey = JSON.stringify([
        current.nodeId,
        current.handleType,
        sourceIds,
      ]);
      const cached = connectionPreviewCacheRef.current;
      const cache =
        cached?.nodes === nodesRef.current &&
        cached.connections === connectionsRef.current &&
        cached.audioPreview === documentIntegration?.audioConnections &&
        cached.sourceKey === sourceKey
          ? cached
          : {
              nodes: nodesRef.current,
              connections: connectionsRef.current,
              audioPreview: documentIntegration?.audioConnections,
              sourceKey,
              results: new Map<string, { error?: unknown }>(),
            };
      connectionPreviewCacheRef.current = cache;

      const hidden = hiddenContainerMemberIDs(nodesRef.current);
      const audioSourcesToPrepare = new Map<string, CanvasNodeData>();
      [...nodesRef.current]
        .sort(
          (a, b) =>
            (a.documentData?.zIndex ?? 0) - (b.documentData?.zIndex ?? 0),
        )
        .reverse()
        .forEach((node) => {
          if (hidden.has(node.id)) return;
          const anchor = getConnectionTargetAnchor(node, current);
          const dx = world.x - anchor.x;
          const dy = world.y - anchor.y;
          const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
          const hitsInside =
            world.x >= node.position.x &&
            world.x <= node.position.x + node.width &&
            world.y >= node.position.y &&
            world.y <= node.position.y + node.height;
          const hitsExpanded =
            world.x >= node.position.x - padding &&
            world.x <= node.position.x + node.width + padding &&
            world.y >= node.position.y - padding &&
            world.y <= node.position.y + node.height + padding;

          if (!hitsHandle && !hitsInside && !hitsExpanded) return;
          isNearNode = true;
          if (
            node.id === current.nodeId ||
            sourceIds.includes(node.id) ||
            (!integrationRef.current &&
              !normalizeConnection(
                current.nodeId,
                node.id,
                nodesRef.current,
                current.handleType,
              ))
          )
            return;

          if (integrationRef.current) {
            const candidateDirection = canvasConnectionDirection(
              current,
              node.id,
            );
            if (
              nodesRef.current.find(
                (item) => item.id === candidateDirection.toNodeId,
              )?.type === "audio"
            ) {
              const candidateSources = new Set(
                sourceIds.length > 1
                  ? sourceIds
                  : [candidateDirection.fromNodeId],
              );
              for (const source of nodesRef.current)
                if (candidateSources.has(source.id))
                  audioSourcesToPrepare.set(source.id, source);
            }
            let validation = cache.results.get(node.id);
            if (!validation) {
              try {
                const state = {
                  nodes: nodesRef.current,
                  connections: connectionsRef.current,
                  backgroundMode,
                  showImageInfo,
                  viewport: viewportRef.current,
                };
                const direction = canvasConnectionDirection(current, node.id);
                const domainTarget = state.nodes.find(
                  (item) => item.id === direction.toNodeId,
                );
                if (domainTarget && isCanvasDomainTarget(domainTarget.type))
                  validateCanvasDomainConnectionPreview(
                    state,
                    sourceIds.length > 1 ? sourceIds : [direction.fromNodeId],
                    direction.toNodeId,
                    documentIntegration?.resolveConnectionMedia,
                  );
                else if (sourceIds.length > 1)
                  connectCanvasDocumentSources(state, sourceIds, node.id);
                else {
                  const direction = canvasConnectionDirection(current, node.id);
                  connectCanvasDocument(
                    state,
                    direction.fromNodeId,
                    direction.toNodeId,
                  );
                }
                if (
                  domainTarget?.type === "audio" &&
                  documentIntegration?.audioConnections
                ) {
                  const ids =
                    sourceIds.length > 1 ? sourceIds : [direction.fromNodeId];
                  const upstreamIds = new Set(ids);
                  const audioSources = state.nodes.filter((source) =>
                    upstreamIds.has(source.id),
                  );
                  documentIntegration.audioConnections.preview(
                    audioSources,
                    domainTarget,
                  );
                }
                validation = {};
              } catch (error) {
                validation = { error };
              }
              cache.results.set(node.id, validation);
            }
            if (validation.error) {
              rejection ??= validation.error;
              return;
            }
          }
          const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
          if (priority < bestPriority) {
            bestNodeId = node.id;
            bestPriority = priority;
            attraction = hitsHandle ? 1 : 0.38;
          }
        });

      // Resolve overlapping candidates together so they cannot cancel each other's pins.
      if (audioSourcesToPrepare.size)
        documentIntegration?.audioConnections?.prepare?.([
          ...audioSourcesToPrepare.values(),
        ]);
      return { nodeId: bestNodeId, isNearNode, error: rejection, attraction };
    },
    [screenToCanvas, backgroundMode, showImageInfo, documentIntegration],
  );

  const viewportBounds = useMemo(
    () => canvasViewBounds(viewport, size, 0),
    [viewport, size],
  );
  const viewBounds = useMemo(
    () => canvasViewBounds(viewport, size),
    [viewport, size],
  );

  const resizedNodeId = nodeResizePreview?.nodeId;
  const resizedNode = useMemo(() => {
    if (!nodeResizePreview) return undefined;
    const node = nodeById.get(nodeResizePreview.nodeId);
    return node && applyCanvasNodeResize(node, nodeResizePreview.rect);
  }, [nodeById, nodeResizePreview]);
  const displayNode = useCallback(
    (node: CanvasNodeData) =>
      node.id === resizedNode?.id ? resizedNode : node,
    [resizedNode],
  );
  const presenceNodes = useMemo(
    () =>
      resizedNode
        ? new Map(nodeById).set(resizedNode.id, resizedNode)
        : nodeById,
    [nodeById, resizedNode],
  );
  useLayoutEffect(() => {
    if (
      !canFramePanel ||
      !savedPanelNode ||
      isFixedCanvasMedia(savedPanelNode)
    ) {
      framedPanel.current = "";
      return;
    }
    if (!size.width || !size.height) return;
    const key = savedPanelNode.id;
    if (key === framedPanel.current) return;
    framedPanel.current = key;
    setViewport((current) =>
      generatorViewport(
        current,
        size,
        savedPanelNode,
        hasCreationRail,
        isEmptyCanvasMedia(savedPanelNode),
      ),
    );
  }, [canFramePanel, savedPanelNode, size, hasCreationRail, setViewport]);
  const activePanel =
    savedPanelNode ??
    (selectedNodes.length === 1 ? selectedNodes[0] : undefined);
  const panelNode = activePanel && displayNode(activePanel);
  const panelY = panelNode ? viewport.y + panelNode.position.y * viewport.k : 0;
  const panelHeight = (panelNode?.height ?? 0) * viewport.k;
  const placement = generatorPlacement(
    size,
    panelY,
    panelHeight,
    panelNode?.type ?? "",
  );
  const panelAnchor =
    placement.follow && canFramePanel && panelNode
      ? {
          centerX:
            viewport.x +
            (panelNode.position.x + panelNode.width / 2) * viewport.k,
          bottom: panelY + panelHeight,
          kind: panelNode.type,
        }
      : undefined;
  const assetValues = panelNode?.documentData?.parameters?.values;
  const assetPanelWidth = assetValues?.assetEvidence
    ? Math.min(
        dramaData(panelNode)?.kind === "character" ? 752 : 960,
        Math.max(0, size.width - panelPadding.left - panelPadding.right),
      )
    : undefined;
  const panelShift =
    panelAnchor &&
    generatorFollowOffset(size, panelPadding, panelAnchor, assetPanelWidth);
  const editInside =
    panelY + panelHeight + SHEET_ACTION_SPACE >
    size.height - panelPadding.bottom;
  const compactPanelID =
    placement.compact && documentIntegration?.renderGenerationPanel
      ? panelNode?.id
      : undefined;
  const tapConnectionTargets = useMemo(() => {
    if (!connectingParams?.tap) return null;
    const fromOutput = connectingParams.handleType === "source";
    const blocked = new Set([connectingParams.nodeId]);
    const pending = [connectingParams.nodeId];
    const nextByNode = new Map<string, string[]>();
    for (const edge of connections) {
      const from = fromOutput ? edge.toNodeId : edge.fromNodeId;
      const to = fromOutput ? edge.fromNodeId : edge.toNodeId;
      const adjacent = nextByNode.get(from) ?? [];
      adjacent.push(to);
      nextByNode.set(from, adjacent);
      if (to === connectingParams.nodeId) blocked.add(from);
    }
    const visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      blocked.add(id);
      pending.push(...(nextByNode.get(id) ?? []));
    }
    return new Set(
      nodes.flatMap((node) => {
        if (blocked.has(node.id)) return [];
        const { fromNodeId, toNodeId } = canvasConnectionDirection(
          connectingParams,
          node.id,
        );
        const from = nodeById.get(fromNodeId),
          to = nodeById.get(toNodeId);
        return from &&
          to &&
          !isFixedCanvasMedia(to) &&
          supportsCanvasConnection(from.type, to.type, from)
          ? [node.id]
          : [];
      }),
    );
  }, [connectingParams, connections, nodeById, nodes]);
  const minimap = useMemo(
    () =>
      isMiniMapOpen && viewportLayer
        ? {
            nodes: nodes
              .filter((node) => !hiddenContainerMembers.has(node.id))
              .map(displayNode),
            viewportSize: size,
            layer: viewportLayer,
          }
        : undefined,
    [
      displayNode,
      hiddenContainerMembers,
      isMiniMapOpen,
      nodes,
      size,
      viewportLayer,
    ],
  );
  const [lastWindow, setLastWindow] = useState<string[]>([]);
  const { details: visibleNodes, overview } = useMemo(() => {
    const visible = new Map(
      spatialIndex.query(viewBounds).map((node) => [node.id, node]),
    );
    // Keep active editors and expanded batches mounted outside their root bounds.
    const pinnedIds = new Set(expandedBatchNodeIds);
    if (selectedNodeIds.size <= 12)
      selectedNodeIds.forEach((id) => pinnedIds.add(id));
    if (resizedNodeId) pinnedIds.add(resizedNodeId);
    if (draggingNodeIds && draggingNodeIds.size <= 100)
      draggingNodeIds.forEach((id) => pinnedIds.add(id));
    if (dialogNodeId) pinnedIds.add(dialogNodeId);
    pinnedIds.forEach((id) => {
      const node = nodeById.get(id);
      if (node) visible.set(id, node);
    });
    retainAdjacentShots(visible, lastWindow, nodeById, viewBounds, viewport.k);
    const rows = [...visible.values()]
      .filter((node) => !hiddenContainerMembers.has(node.id))
      .sort((a, b) => (nodeOrder.get(a.id) ?? 0) - (nodeOrder.get(b.id) ?? 0));
    return canvasDetail(
      rows,
      viewport.k,
      selectedNodeIds,
      pinnedIds,
      lastWindow,
      viewportBounds,
    );
  }, [
    viewport.k,
    lastWindow,
    viewportBounds,
    hiddenContainerMembers,
    spatialIndex,
    viewBounds,
    selectedNodeIds,
    expandedBatchNodeIds,
    dialogNodeId,
    nodeById,
    nodeOrder,
    draggingNodeIds,
    resizedNodeId,
  ]);

  const [selectVisibleConnections] = useState(createVisibleConnectionSelector);
  const visibleConnections = useMemo(
    () =>
      showConnections
        ? selectVisibleConnections(
            connections,
            spatialIndex,
            viewBounds,
            draggingNodeIds,
            resizedNode,
            spatialIndex.hiddenContainerMembers,
          )
        : [],
    [
      showConnections,
      selectVisibleConnections,
      connections,
      spatialIndex,
      viewBounds,
      draggingNodeIds,
      resizedNode,
    ],
  );
  const selectConnection = useCallback(
    (id: string) => {
      setSelectedConnectionId(id);
      setSelectedNodeIds(new Set());
      setContextMenu(null);
    },
    [setSelectedNodeIds],
  );
  const openConnectionMenu = useCallback(
    (event: ReactMouseEvent<SVGPathElement>, id: string) => {
      selectConnection(id);
      setContextMenu({
        type: "connection",
        x: event.clientX,
        y: event.clientY,
        connectionId: id,
      });
    },
    [selectConnection],
  );
  useLayoutEffect(() => {
    releasedDragSessionRef.current?.settle(currentGraph().nodes);
    releasedDragSessionRef.current = null;
    nodeDragRef.current?.session.refresh(nodes);
  }, [
    nodes,
    connections,
    isNodeDragging,
    selectedNodeIds,
    showConnections,
    currentGraph,
  ]);
  useEffect(
    () => () => {
      const drag = nodeDragRef.current;
      const resize = nodeResizeRef.current;
      const connection = connectionDragRef.current;
      const selection = selectionGestureRef.current;
      nodeDragRef.current = null;
      nodeResizeRef.current = null;
      connectionDragRef.current = null;
      selectionGestureRef.current = null;
      if (drag) {
        window.clearTimeout(drag.releaseTimer);
        drag.session.cancel();
        releaseCanvasPointer(drag);
      }
      if (resize) {
        if (resize.frame !== null) cancelAnimationFrame(resize.frame);
        releaseCanvasPointer(resize);
      }
      if (selection) releaseCanvasPointer(selection);
      if (connection) releaseCanvasPointer(connection);
    },
    [],
  );
  // The same selection drives the node actions, generator and assistant.
  // A second cached ID could keep actions attached to a previously selected video.
  const toolbarNode =
    !deferNodeTools &&
    selectedNodes.length === 1 &&
    !selectionBox &&
    !(
      documentIntegration?.renderGenerationPanel &&
      !isMobile &&
      isEmptyCanvasMedia(selectedNodes[0]) &&
      !selectedNodes[0].documentData?.parameters?.values?.assetEvidence
    )
      ? selectedNodes[0]
      : null;
  const stackGallery = useMemo(() => {
    const container = stackGalleryID ? nodeById.get(stackGalleryID) : undefined;
    if (!container || containerKind(container) !== "stack") return null;
    const descendants = canvasSubtreeIDs(nodes, [container.id]);
    return {
      container,
      members: nodes.filter(
        (node) => descendants.has(node.id) && !containerKind(node),
      ),
    };
  }, [stackGalleryID, nodeById, nodes]);
  const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
  const derivationSource =
    imageDerivation && nodeById.get(imageDerivation.nodeId);
  const superResolveNode = superResolveNodeId
    ? nodeById.get(superResolveNodeId) || null
    : null;
  const contextMenuNode =
    contextMenu?.type === "node"
      ? nodeById.get(contextMenu.nodeId) || null
      : null;
  const assetReferenceNode =
    assetReference && assetReference.owner === assetPanelOwner
      ? nodeById.get(assetReference.nodeId)
      : undefined;
  const referencedByIds = useMemo(
    () =>
      assetReferenceNode
        ? new Set(
            connections
              .filter((edge) => edge.fromNodeId === assetReferenceNode.id)
              .map((edge) => edge.toNodeId),
          )
        : undefined,
    [connections, assetReferenceNode],
  );
  const previewNode = previewNodeId
    ? nodeById.get(previewNodeId) || null
    : null;
  const previewContent = previewImageId
    ? previewNode?.metadata?.images?.find(
        (image) => image.id === previewImageId,
      )?.content
    : previewNode?.metadata?.content;
  const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
  const [focusedInputNode, setFocusedInputNode] = useState<string>();
  const [textEditorId, setTextEditorId] = useState<string | null>(null);
  const registerTextEditor = useCallback((id: string) => {
    setTextEditorId(id);
    return () =>
      setTextEditorId((current) => (current === id ? null : current));
  }, []);
  const selectionChanged = documentIntegration?.onSelectionChange;
  useLayoutEffect(() => {
    if (!selectionChanged) return;
    const live = new Set(selectedNodes.map((node) => node.id));
    selectionChanged([...selectedNodeIds].filter((id) => live.has(id)));
  }, [selectionChanged, selectedNodeIds, selectedNodes]);
  const onActivity = documentIntegration?.onActivity;
  const frozen = documentIntegration?.frozen;
  const connectingNode = connectingParams?.nodeId;
  useEffect(() => {
    if (!onActivity) return;
    const selected = [...selectedNodeIds].slice(0, 12);
    const moving = nodeDragRef.current?.session.movedIds;
    if (!frozen && resizedNodeId) {
      onActivity({ kind: "resize", nodeIds: [resizedNodeId] });
    } else if (!frozen && isNodeDragging && moving?.size) {
      onActivity({ kind: "move", nodeIds: [...moving].slice(0, 12) });
    } else if (!frozen && connectionDragging && connectingNode) {
      onActivity({ kind: "connect", nodeIds: [connectingNode] });
    } else if (!frozen && focusedInputNode) {
      onActivity({ kind: "edit", nodeIds: [focusedInputNode] });
    } else {
      onActivity(
        selected.length ? { kind: "select", nodeIds: selected } : null,
      );
    }
  }, [
    onActivity,
    frozen,
    resizedNodeId,
    isNodeDragging,
    connectionDragging,
    connectingNode,
    focusedInputNode,
    selectedNodeIds,
  ]);
  const prepareAudioSources = documentIntegration?.audioConnections?.prepare;
  useEffect(() => {
    prepareAudioSources?.(selectedNodes);
  }, [prepareAudioSources, selectedNodes]);
  const canGroupSelection = hasMultipleSelectedNodes;
  const canUngroupSelection = canUngroupSelectedNodes(
    selectedNodeIds,
    selectedNodes,
  );
  const activeNodeId = hasMultipleSelectedNodes
    ? null
    : hoveredNodeId ||
      (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
  const relatedHighlight = useMemo(() => {
    const nodeIds = new Set<string>();
    const connectionIds = new Set<string>();

    if (!activeNodeId) return { nodeIds, connectionIds };

    const addNode = (nodeId: string) => {
      nodeIds.add(nodeId);
      if (nodeById.get(nodeId)?.type === CanvasNodeType.Group)
        nodes.forEach(
          (node) => node.metadata?.groupId === nodeId && nodeIds.add(node.id),
        );
    };
    addNode(activeNodeId);
    canvasIncidentConnections(connections, [activeNodeId]).forEach(
      (connection) => {
        connectionIds.add(connection.id);
        addNode(connection.fromNodeId);
        addNode(connection.toNodeId);
      },
    );

    return { nodeIds, connectionIds };
  }, [activeNodeId, connections, nodeById, nodes]);

  const inputsByTarget = useMemo(
    () => indexCanvasInputs(connections),
    [connections],
  );
  const [assetPreviews, setAssetPreviews] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const showAssetPreview = useCallback((id: string, visible: boolean) => {
    setAssetPreviews((previous) => {
      if (previous.has(id) === visible) return previous;
      const next = new Set(previous);
      if (visible) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const previewNodes = useMemo(
    () =>
      canvasPreviewNodes(visibleNodes, nodeById, inputsByTarget.incoming, [
        ...assetPreviews,
        previewNodeId,
        stackGalleryID,
        infoNodeId,
        assetReferenceNode?.id,
        referencePickerNodeId,
      ]),
    [
      assetPreviews,
      visibleNodes,
      nodeById,
      inputsByTarget,
      previewNodeId,
      stackGalleryID,
      infoNodeId,
      assetReferenceNode,
      referencePickerNodeId,
    ],
  );
  const renewPreview = useCanvasFilePreviews(
    previewNodes,
    !!documentIntegration &&
      (documentIntegration.mediaEnabled ?? !documentIntegration.frozen),
    setNodesState,
    documentIntegration?.mediaContext,
  );
  const referenceIndex = useMemo(
    () =>
      buildCanvasReferenceIndex(nodes, connections, inputsByTarget, nodeById),
    [nodes, connections, inputsByTarget, nodeById],
  );
  const connectedNodesByNodeId = referenceIndex.connected;
  const configInputsById = useMemo(() => {
    const map = new Map<string, NodeGenerationInput[]>();
    visibleNodes.forEach((node) => {
      if (node.type !== CanvasNodeType.Config) return;
      map.set(
        node.id,
        buildNodeGenerationInputs(node.id, nodes, referenceIndex),
      );
    });
    return map;
  }, [referenceIndex, nodes, visibleNodes]);
  const [selectMentions] = useState(createVisibleMentionSelector);
  const mentionReferencesByNodeId = useMemo(
    () => selectMentions(visibleNodes, nodes, referenceIndex),
    [selectMentions, referenceIndex, nodes, visibleNodes],
  );
  const referenceConnectedNodeIds = useMemo(
    () =>
      new Set(
        [
          referencePickerNodeId,
          ...(referencePickerNodeId
            ? connectedNodesByNodeId
                .get(referencePickerNodeId)
                ?.flatMap((node) =>
                  node.type === CanvasNodeType.Group
                    ? [
                        node.id,
                        ...getGroupResourceNodes(node.id, nodes).map(
                          (child) => child.id,
                        ),
                      ]
                    : [node.id],
                ) || []
            : []),
        ].filter((id): id is string => Boolean(id)),
      ),
    [connectedNodesByNodeId, nodes, referencePickerNodeId],
  );
  const [cinemaCreate, setCinemaCreate] = useState<{
    kind: CinemaKind;
    position: Position;
    explicit: boolean;
  } | null>(null);
  const createNode = useCallback(
    (type: CanvasNodeTypeId, position?: Position) => {
      const capacity = canvasCapacityIssue(
        currentGraph().nodes.length + 1,
        currentGraph().connections.length,
      );
      if (capacity) {
        warn(capacity);
        return;
      }
      const targetPosition = position || getCanvasCenter();
      if (isDramaKind(type)) {
        return integrationRef.current?.createDramaNode?.(type, targetPosition);
      }
      if (type.startsWith("cinema_studio:")) {
        const kind = type.split(":")[1] as CinemaKind;
        if (cinemaKinds.includes(kind))
          setCinemaCreate({
            kind,
            position: targetPosition,
            explicit: !!position,
          });
        return;
      }
      const configMetadata =
        type === CanvasNodeType.Config
          ? {
              model: effectiveConfig.imageModel || effectiveConfig.model,
              size: effectiveConfig.size,
              count: getGenerationCount(
                effectiveConfig.canvasImageCount || effectiveConfig.count,
              ),
            }
          : undefined;
      let newNode = createCanvasNode(
        type,
        targetPosition,
        configMetadata,
        nodesRef.current,
      );
      if (type === stickyNoteType) {
        const actor = integrationRef.current?.noteActor;
        newNode = changeStickyNote(newNode, {
          color: "indigo",
          ...(actor ? { author: actor.name, showAuthor: true } : {}),
        });
      }
      if (!position)
        newNode.position = placeCanvasNode(
          !isMobile && integrationRef.current?.renderGenerationPanel
            ? generatorCenter(
                targetPosition,
                type,
                newNode.height,
                size.height,
                viewportRef.current.k,
              )
            : targetPosition,
          newNode,
          currentGraph().nodes,
        );

      if (!setNodes((prev) => [...prev, newNode])) return;
      if (!position) {
        const compact = compactNodeViewport(
          size,
          newNode,
          viewportRef.current.k,
          hasCreationRail,
        );
        if (compact) setViewport(compact);
        else revealCreatedNodes([newNode]);
      }
      setSelectedNodeIds(new Set([newNode.id]));
      setSelectedConnectionId(null);
      const definition = getNodeDefinition(type);
      // Display-only plugin nodes with hidePanel do not open a panel; custom Panels require autoOpenPanel on creation.
      // Plugin nodes declaring useBuiltinPanel open the built-in generation panel on creation, like image nodes.
      // All resource nodes expose their independent generation input on creation.
      const wantsPanel = definition?.hidePanel
        ? false
        : definition?.Panel
          ? Boolean(definition.autoOpenPanel)
          : definition?.useBuiltinPanel
            ? true
            : isBuiltinType(type) && type !== CanvasNodeType.Group;
      setDialogNodeId(wantsPanel && !isMobile ? newNode.id : null);
      return newNode.id;
    },
    [
      currentGraph,
      getCanvasCenter,
      effectiveConfig.imageModel,
      effectiveConfig.model,
      effectiveConfig.size,
      effectiveConfig.canvasImageCount,
      effectiveConfig.count,
      isMobile,
      size,
      setNodes,
      setSelectedNodeIds,
      warn,
      hasCreationRail,
      setViewport,
      revealCreatedNodes,
    ],
  );

  const deleteNodes = useCallback(
    (ids: Set<string>) => {
      if (!ids.size) return;
      const allIds = canvasSubtreeIDs(nodesRef.current, ids);
      if (!nodesRef.current.some((node) => allIds.has(node.id))) return;
      if (
        integrationRef.current?.activityControls?.current?.blocked(
          allIds,
          "delete",
        )
      )
        return;
      // Removing a focused node otherwise leaves focus on body and the
      // next undo shortcut falls outside the canvas keyboard scope.
      const focused =
        document.activeElement?.closest<HTMLElement>("[data-node-id]");
      if (
        focused &&
        containerRef.current?.contains(focused) &&
        allIds.has(focused.dataset.nodeId!)
      )
        containerRef.current.focus({ preventScroll: true });
      const next = removeCanvasReferences(
        nodesRef.current,
        connectionsRef.current,
        { nodeIds: allIds },
      );
      nodesRef.current = next.nodes;
      connectionsRef.current = next.connections;
      setNodes(next.nodes);
      setConnections(next.connections);
      setSelectedNodeIds(new Set());
      setSelectedConnectionId(null);
      setHoveredNodeId((current) =>
        current && allIds.has(current) ? null : current,
      );
      setDialogNodeId((current) =>
        current && allIds.has(current) ? null : current,
      );
      setInfoNodeId((current) =>
        current && allIds.has(current) ? null : current,
      );
      setImageDerivation((current) =>
        current && allIds.has(current.nodeId) ? null : current,
      );
      setReferencePickerNodeId((current) =>
        current && allIds.has(current) ? null : current,
      );
      setExpandedBatchNodeIds(
        (current) =>
          new Set([...current].filter((nodeId) => !allIds.has(nodeId))),
      );
      setContextMenu((current) =>
        current?.type === "node" && allIds.has(current.nodeId) ? null : current,
      );
    },
    [setConnections, setNodes, setSelectedNodeIds],
  );

  const readSelection = useCallback(
    () =>
      visibleContainerSelection(
        currentGraph().nodes,
        new Set(model.store.getSnapshot().selection),
      ),
    [currentGraph, model],
  );

  const groupSelection = useCallback(() => {
    if (integrationRef.current?.frozen) return;
    const selectedIds = readSelection();
    const graph = currentGraph();
    const members = selectedContainerRoots(graph.nodes, selectedIds);
    if (members.length < 2) return;
    const rect = getGroupWrapRect(members);
    const created = createCanvasNode(CanvasNodeType.Group, {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
    });
    const result = applyGroupSelection(
      selectedIds,
      graph.nodes,
      graph.connections,
      {
        ...created,
        position: { x: rect.x, y: rect.y },
        width: rect.width,
        height: rect.height,
      },
    );
    if (!result || !applyNodeGraph(result)) return;
    setSelectedNodeIds(new Set(result.selectedIds));
    setSelectedConnectionId(null);
    setDialogNodeId(null);
    setContextMenu(null);
  }, [applyNodeGraph, currentGraph, readSelection, setSelectedNodeIds]);

  const stackSelection = useCallback(() => {
    if (integrationRef.current?.frozen) return;
    const selected = selectedNodeIdsRef.current,
      members = selectedContainerRoots(nodesRef.current, selected);
    if (members.length < 2) return;
    const bounds = getGroupWrapRect(members);
    const stack = {
      ...createCanvasNode(CanvasNodeType.Group, {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2,
      }),
      title: "堆叠",
      width: 360,
      height: 240,
    };
    if (!setNodes(createContainer(nodesRef.current, selected, stack, "stack")))
      return;
    setSelectedNodeIds(new Set([stack.id]));
    setSelectedConnectionId(null);
    setDialogNodeId(null);
    setContextMenu(null);
  }, [setNodes, setSelectedNodeIds]);

  const ungroupSelection = useCallback(
    (id?: string) => {
      if (integrationRef.current?.frozen) return;
      const { nodes, connections } = currentGraph();
      const result = applyUngroupSelection(
        id ? new Set([id]) : readSelection(),
        nodes,
        connections,
      );
      if (!result || !applyNodeGraph(result)) return;
      setSelectedNodeIds(new Set(result.selectedIds));
      setSelectedConnectionId(null);
      setDialogNodeId(null);
      setContextMenu(null);
    },
    [applyNodeGraph, currentGraph, readSelection, setSelectedNodeIds],
  );

  const deleteConnection = useCallback(
    (connectionId: string) => {
      if (!connectionsRef.current.some((item) => item.id === connectionId))
        return;
      const next = removeCanvasReferences(
        nodesRef.current,
        connectionsRef.current,
        { connectionIds: new Set([connectionId]) },
      );
      nodesRef.current = next.nodes;
      connectionsRef.current = next.connections;
      setNodes(next.nodes);
      setConnections(next.connections);
      setSelectedConnectionId((current) =>
        current === connectionId ? null : current,
      );
      setContextMenu((current) =>
        current?.type === "connection" && current.connectionId === connectionId
          ? null
          : current,
      );
    },
    [setConnections, setNodes],
  );

  const disconnectNodeReference = useCallback(
    (fromNodeId: string, toNodeId: string) => {
      const next = removeCanvasReferences(
        nodesRef.current,
        connectionsRef.current,
        { source: { fromNodeId, toNodeId } },
      );
      nodesRef.current = next.nodes;
      connectionsRef.current = next.connections;
      setNodes(next.nodes);
      setConnections(next.connections);
    },
    [setConnections, setNodes],
  );

  const [mediaPick, setMediaPick] = useState<{
    target: string | null;
    kinds: string[];
  } | null>(null);
  const mediaPickResolver = useRef<
    ((node: CanvasNodeData | null) => void) | null
  >(null);
  const finishMediaPick = useCallback((node: CanvasNodeData | null) => {
    mediaPickResolver.current?.(node);
    mediaPickResolver.current = null;
    setMediaPick(null);
    setReferencePickerNodeId(null);
  }, []);
  const selectCanvasMedia = useCallback<CanvasMediaSelection>(
    (target, kinds, signal) => {
      finishMediaPick(null);
      if (
        signal.aborted ||
        integrationRef.current?.frozen ||
        (target !== null &&
          !nodesRef.current.some((node) => node.id === target))
      )
        return Promise.resolve(null);
      setMediaPick({ target, kinds });
      // The studio owns a transient selection without creating a draft node.
      setReferencePickerNodeId(target ?? "character-studio");
      if (target) setSelectedNodeIds(new Set([target]));
      setSelectedConnectionId(null);
      setDialogNodeId(null);
      return new Promise((resolve) => {
        const abort = () => finishMediaPick(null);
        signal.addEventListener("abort", abort, { once: true });
        mediaPickResolver.current = (node) => {
          signal.removeEventListener("abort", abort);
          resolve(node);
        };
      });
    },
    [finishMediaPick, setSelectedNodeIds],
  );
  useEffect(() => {
    if (
      !mediaPick ||
      (!documentIntegration?.frozen &&
        (mediaPick.target === null ||
          nodes.some((node) => node.id === mediaPick.target)))
    )
      return;
    const resolver = mediaPickResolver.current;
    queueMicrotask(() => {
      if (resolver === mediaPickResolver.current) finishMediaPick(null);
    });
  }, [mediaPick, nodes, documentIntegration?.frozen, finishMediaPick]);
  useEffect(
    () => () => {
      mediaPickResolver.current?.(null);
      mediaPickResolver.current = null;
    },
    [],
  );
  const startNodeReferenceSelection = useCallback(
    (nodeId: string) => {
      setReferencePickerNodeId(nodeId);
      setSelectedNodeIds(new Set([nodeId]));
      setSelectedConnectionId(null);
      setDialogNodeId(null);
    },
    [setSelectedNodeIds],
  );

  const exitNodeReferenceSelection = useCallback(() => {
    if (mediaPick) {
      finishMediaPick(null);
      return;
    }
    if (!referencePickerNodeId) return;
    setSelectedNodeIds(new Set([referencePickerNodeId]));
    setDialogNodeId(referencePickerNodeId);
    setReferencePickerNodeId(null);
  }, [mediaPick, referencePickerNodeId, setSelectedNodeIds, finishMediaPick]);

  const selectNodeReference = useCallback(
    (fromNodeId: string) => {
      if (mediaPick) {
        const node = nodesRef.current.find((item) => item.id === fromNodeId);
        if (
          node &&
          isCanvasMediaCandidate(node, mediaPick.target, mediaPick.kinds) &&
          !integrationRef.current?.frozen
        )
          finishMediaPick(node);
        return;
      }
      if (!referencePickerNodeId || referenceConnectedNodeIds.has(fromNodeId))
        return;
      const source = nodesRef.current.find((node) => node.id === fromNodeId);
      if (integrationRef.current) {
        const target = nodesRef.current.find(
          (node) => node.id === referencePickerNodeId,
        );
        if (target?.type === "audio" && integrationRef.current.audioConnections)
          connectDomainNodes([fromNodeId], referencePickerNodeId);
        else connectDocumentNodes(fromNodeId, referencePickerNodeId);
        return;
      }
      if (!source || !isCanvasReferenceNode(source, nodesRef.current)) return;
      setConnections((prev) => [
        ...prev,
        { id: nanoid(), fromNodeId, toNodeId: referencePickerNodeId },
      ]);
    },
    [
      connectDocumentNodes,
      connectDomainNodes,
      referenceConnectedNodeIds,
      referencePickerNodeId,
      mediaPick,
      finishMediaPick,
      setConnections,
    ],
  );

  useEffect(() => {
    if (!referencePickerNodeId) return;
    const exit = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isCanvasShortcut(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      exitNodeReferenceSelection();
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [exitNodeReferenceSelection, referencePickerNodeId]);

  const deselectCanvas = useCallback(() => {
    cancelPendingConnectionCreate();
    setSelectedNodeIds(new Set());
    setSelectedConnectionId(null);
    setContextMenu(null);
    endSelectionBox();
    setHoveredNodeId(null);
    setDialogNodeId(null);
  }, [cancelPendingConnectionCreate, endSelectionBox, setSelectedNodeIds]);

  const clearCanvas = useCallback(() => {
    setNodes([]);
    setConnections([]);
    setInfoNodeId(null);
    setImageDerivation(null);
    setPreviewNodeId(null);
    deselectCanvas();
    setClearConfirmOpen(false);
  }, [deselectCanvas, setConnections, setNodes]);

  const toolbox = view.toolbox ?? [];
  function toggleTool(id: string) {
    const keep = toolbox.filter((key) => key !== id && nodeById.has(key));
    updateView({ toolbox: toolbox.includes(id) ? keep : [id, ...keep] });
  }
  function assetSnapshot(n: CanvasNodeData) {
    return captureCanvasSelection([n], [], new Set([n.id]));
  }
  function toggleSync(id: string) {
    if (integrationRef.current?.frozen) return;
    const graph = currentGraph();
    const source = graph.nodes.find((n) => n.id === id);
    if (!source) return;
    const group = source.documentData?.parameters?.values?.assetSync;
    if (group) {
      applyNodeGraph({
        ...graph,
        nodes: graph.nodes.map((n) =>
          n.documentData?.parameters?.values?.assetSync === group
            ? linkAssetNode(n)
            : n,
        ),
      });
      return;
    }
    const composer = source.serviceData?.config?.draft?.composer;
    if (!composer || composer.references?.length) {
      warn("请先移除引用素材再同步提示词");
      return;
    }
    const key = crypto.randomUUID();
    const [copy] = instantiateCanvasClipboard(assetSnapshot(source), {
      x: source.width + 96,
      y: 0,
    }).nodes;
    const next = linkAssetNode(copy, key);
    if (
      !applyNodeGraph({
        ...graph,
        nodes: [
          ...graph.nodes.map((n) => (n.id === id ? linkAssetNode(n, key) : n)),
          next,
        ],
      })
    )
      return;
    setSelectedNodeIds(new Set([next.id]));
    setDialogNodeId(next.id);
    revealCreatedNodes([next]);
  }
  function captureSelection(nodeId?: string) {
    const { nodes, connections } = currentGraph();
    const selected = readSelection();
    return captureCanvasSelection(
      nodes,
      connections,
      nodeId && !selected.has(nodeId) ? new Set([nodeId]) : selected,
    );
  }

  function insertFragment(
    clipboard: CanvasClipboard,
    target: Position | "duplicate" | undefined,
  ) {
    if (integrationRef.current?.frozen || !clipboard.nodes.length) return;
    let offset = { x: 36, y: 36 };
    if (target !== "duplicate") {
      const bounds = nodeBounds(clipboard.nodes);
      const placed = placeCanvasNode(
        target ?? getCanvasCenter(),
        {
          width: bounds.right - bounds.left,
          height: bounds.bottom - bounds.top,
        },
        target ? [] : currentGraph().nodes,
      );
      offset = { x: placed.x - bounds.left, y: placed.y - bounds.top };
    }
    const next = instantiateCanvasClipboard(clipboard, offset);
    if (!appendGraph(next)) return;
    const roots = selectedContainerRoots(
      next.nodes,
      new Set(next.nodes.map((node) => node.id)),
    );
    setSelectedNodeIds(new Set(roots.map((node) => node.id)));
    setSelectedConnectionId(null);
    setContextMenu(null);
    setDialogNodeId(
      next.nodes.length === 1 && next.nodes[0].type !== CanvasNodeType.Group
        ? next.nodes[0].id
        : null,
    );
    if (!target) revealCreatedNodes(next.nodes);
  }

  const visitActivity = useCallback(
    (next: ViewportTransform) => {
      if (hasGraphGesture() || viewportPointerOwner.current) return false;
      if (focusAnimRef.current) {
        cancelAnimationFrame(focusAnimRef.current);
        focusAnimRef.current = null;
      }
      setViewport(next);
      return true;
    },
    [hasGraphGesture, setViewport],
  );

  const frameNodes = useCallback(
    (members: CanvasNodeData[]) => {
      if (!members.length) return;
      if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
      setViewport(fitCanvasNodes(members, size, hasCreationRail));
      setContextMenu(null);
    },
    [size, setViewport, hasCreationRail],
  );

  const hasMultipleRoots = useMemo(() => {
    let roots = 0;
    return nodes.some((n) => !n.metadata?.groupId && ++roots > 1);
  }, [nodes]);
  const layoutScope = useMemo(() => {
    if (selectedNodeIds.size < 2)
      return hasMultipleRoots ? "canvas" : undefined;
    const roots = selectedContainerRoots(
      selectedNodes,
      selectedNodeIds,
      nodeById,
    );
    const parent = roots[0]?.metadata?.groupId;
    return roots.length > 1 &&
      roots.every((node) => node.metadata?.groupId === parent)
      ? "selection"
      : undefined;
  }, [hasMultipleRoots, selectedNodeIds, selectedNodes, nodeById]);
  const arrangeNodes = useCallback(
    (mode: CanvasLayoutMode) => {
      if (integrationRef.current?.frozen) return;
      const current = currentGraph().nodes;
      const selected = selectedNodeIdsRef.current;
      if (!layoutScope || (layoutScope === "selection" && selected.size < 2))
        return;
      const targets =
        layoutScope === "selection"
          ? selected
          : new Set(
              current.filter((n) => !n.metadata?.groupId).map((n) => n.id),
            );
      const arranged = layoutCanvasSelection(
        current,
        targets,
        mode,
        currentGraph().connections,
        canvasFrame(size, hasCreationRail),
      );
      if (arranged !== current && !setNodes(arranged)) return;
      setDialogNodeId(null);
      frameNodes(selectedContainerRoots(arranged, targets));
    },
    [currentGraph, layoutScope, size, hasCreationRail, setNodes, frameNodes],
  );

  const resetViewport = useCallback(() => {
    if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
    const hidden = hiddenContainerMemberIDs(nodesRef.current);
    setViewport(
      fitCanvasNodes(
        nodesRef.current.filter((node) => !hidden.has(node.id)),
        size,
        hasCreationRail,
      ),
    );
    setContextMenu(null);
  }, [size, setViewport, hasCreationRail]);

  const fitSelection = useCallback(() => {
    const selected = nodesRef.current.filter((node) =>
      selectedNodeIdsRef.current.has(node.id),
    );
    frameNodes(selected);
  }, [frameNodes]);

  const focusNode = useCallback(
    (nodeId: string, mode: "generator" | "body" | "navigate" = "navigate") => {
      let node = nodesRef.current.find((item) => item.id === nodeId);
      if (!node) return;
      let parent = node.metadata?.groupId;
      const visited = new Set<string>();
      while (parent && !visited.has(parent)) {
        visited.add(parent);
        const container = nodesRef.current.find((item) => item.id === parent);
        if (!container) break;
        if (containerKind(container) === "stack") {
          setStackGalleryID(container.id);
          node = container;
          nodeId = container.id;
        }
        parent = container.metadata?.groupId;
      }
      const worldX = node.position.x + node.width / 2;
      const worldY = node.position.y + node.height / 2;
      const k = Math.min(
        Math.max(
          Math.min(
            (size.width * 0.6) / node.width,
            (size.height * 0.6) / node.height,
          ),
          0.05,
        ),
        1,
      );
      const current = viewportRef.current;
      const locateGenerator =
        mode === "navigate" &&
        canFramePanel &&
        !referencePickerNodeId &&
        generatorHeight(node.type) > 0 &&
        !isFixedCanvasMedia(node) &&
        !getNodeDefinition(node.type)?.hidePanel;
      if (locateGenerator) {
        framedPanel.current = nodeId;
        setDialogNodeId(nodeId);
      }
      const target =
        mode === "generator" || locateGenerator
          ? generatorViewport(
              locateGenerator ? { ...current, k } : current,
              size,
              node,
              hasCreationRail,
              isEmptyCanvasMedia(node),
              "center",
            )
          : mode === "body"
            ? fitCanvasNodes([node], size, hasCreationRail, current.k)
            : (compactNodeViewport(size, node, 1, hasCreationRail) ?? {
                x: size.width / 2 - worldX * k,
                y: size.height / 2 - worldY * k,
                k,
              });
      setSelectedNodeIds(new Set([nodeId]));
      setSelectedConnectionId(null);
      setContextMenu(null);

      if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
      const start = { ...viewportRef.current };
      const focusElement = () => {
        const element = Array.from(
          containerRef.current?.querySelectorAll<HTMLElement>(
            "[data-node-id]",
          ) ?? [],
        ).find((item) => item.dataset.nodeId === nodeId);
        element?.focus({ preventScroll: true });
      };
      if (mode !== "navigate") {
        focusElement();
        if (
          (target.x === current.x &&
            target.y === current.y &&
            target.k === current.k) ||
          window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
        ) {
          focusAnimRef.current = null;
          if (target !== current) setViewport(target);
          return;
        }
      }
      const duration = mode === "navigate" ? 450 : 280;
      const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
      let startTime: number | null = null;
      const step = (now: number) => {
        if (startTime === null) startTime = now;
        const progress = Math.min((now - startTime) / duration, 1);
        const t = easeOutCubic(progress);
        setViewport({
          x: start.x + (target.x - start.x) * t,
          y: start.y + (target.y - start.y) * t,
          k: start.k + (target.k - start.k) * t,
        });
        focusAnimRef.current =
          progress < 1 ? requestAnimationFrame(step) : null;
        if (progress === 1 && mode === "navigate") focusElement();
      };
      focusAnimRef.current = requestAnimationFrame(step);
    },
    [
      size,
      canFramePanel,
      referencePickerNodeId,
      hasCreationRail,
      setSelectedNodeIds,
      setViewport,
    ],
  );

  useEffect(
    () => () =>
      void (focusAnimRef.current && cancelAnimationFrame(focusAnimRef.current)),
    [],
  );

  const focusedLink = useRef<string | undefined>(undefined);
  const linkedNode = documentIntegration?.initialNodeID;
  const frameOnlyIDs = documentIntegration?.frameNodeIDs;
  const linkedBatch = frameOnlyIDs ?? documentIntegration?.createdNodeIDs;
  const linkKey =
    documentIntegration?.focusRequest ??
    (linkedBatch?.length
      ? JSON.stringify([linkedNode, ...linkedBatch])
      : linkedNode);
  const linkedShotVideo = linkedNode && isShotVideo(nodeById.get(linkedNode));
  const takeCamera = useCallback(() => {
    focusedLink.current = linkKey;
    if (focusAnimRef.current !== null) {
      cancelAnimationFrame(focusAnimRef.current);
      focusAnimRef.current = null;
    }
    integrationRef.current?.onManualViewport?.();
  }, [linkKey]);
  const onViewportPointerOwnerChange = useCallback(
    (active: boolean) => {
      viewportPointerOwner.current = active;
      if (!active) return;
      // The workspace saw pointerdown first. Navigation never starts a draft.
      pressedCanvasPointers.current.clear();
      setSelectionBeforePress(null);
      setContextMenu(null);
      takeCamera();
    },
    [takeCamera],
  );
  useLayoutEffect(() => {
    if (viewportPointerOwner.current) focusedLink.current = linkKey;
  }, [linkKey]);
  useEffect(() => {
    if (!linkedNode) {
      focusedLink.current = undefined;
      return;
    }
    if (
      focusedLink.current === linkKey ||
      size.width <= 0 ||
      size.height <= 0 ||
      !nodeById.has(linkedNode) ||
      linkedBatch?.some((id) => !nodeById.has(id))
    )
      return;
    const frame = requestAnimationFrame(() => {
      // A manual pan may have consumed this request since the frame was queued.
      if (focusedLink.current === linkKey || viewportPointerOwner.current)
        return;
      focusedLink.current = linkKey;
      if (linkedBatch?.length && (frameOnlyIDs || linkedBatch.length > 1)) {
        // The Agent receipt may precede Yjs. Frame the committed card sizes once the whole batch arrives.
        const batch = linkedBatch.map((id) => nodeById.get(id)!);
        setDialogNodeId(null);
        if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        frameBatch(batch);
        return;
      }
      focusNode(linkedNode);
      if (linkedShotVideo) setDialogNodeId(linkedNode);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    linkKey,
    linkedNode,
    linkedBatch,
    frameOnlyIDs,
    linkedShotVideo,
    nodeById,
    size.width,
    size.height,
    focusNode,
    frameBatch,
    setSelectedNodeIds,
  ]);

  const setZoomScale = useCallback(
    (scale: number) => {
      if (focusAnimRef.current) cancelAnimationFrame(focusAnimRef.current);
      setViewport((prev) =>
        zoomAt(prev, { x: size.width / 2, y: size.height / 2 }, scale),
      );
      setContextMenu(null);
    },
    [size.height, size.width, setViewport],
  );

  // A history change can remove the focused node. Keep subsequent shortcuts on the stage.
  const preserveHistoryFocus = useCallback(() => {
    const active = document.activeElement?.closest("[data-node-id]");
    if (active && containerRef.current?.contains(active))
      containerRef.current.focus({ preventScroll: true });
  }, []);

  const commitCameraWindow = (next: ViewportTransform) => {
    setLastWindow(
      next.k === viewport.k ? visibleNodes.map((node) => node.id) : [],
    );
    setViewport(next);
  };
  const sdk = useWorkspacePlugin({
    captureSelection,
    insertFragment,
    model,
    viewport,
    viewportPointerOwner,
    size,
    integration: documentIntegration,

    navigate: (next) => {
      // Anchored panels must follow the live camera even inside the overscan.
      if (
        viewportPointerOwner.current &&
        !selectedNodeIds.size &&
        !dialogNodeId &&
        canReuseCanvasWindow(
          viewport,
          next,
          size,
          viewportBounds.left - viewBounds.left,
          visibleNodes.length,
        )
      )
        return;
      if (focusAnimRef.current) {
        cancelAnimationFrame(focusAnimRef.current);
        focusAnimRef.current = null;
      }
      commitCameraWindow(next);
      setContextMenu(null);
    },
    admit: (graph) => admitGraph(graph.nodes, graph.connections),
    create: createNode,

    connect: (from, to) =>
      connectNodes({ nodeId: from, handleType: "source" }, to),

    canGroup: () =>
      canGroupSelectedNodes(readSelection(), currentGraph().nodes),
    group: groupSelection,
    canUngroup: (id) =>
      canUngroupSelectedNodes(
        id ? new Set([id]) : readSelection(),
        currentGraph().nodes,
      ),
    ungroup: ungroupSelection,

    focus: focusNode,
  });
  function runGroupCommand() {
    if (sdk.editor.plugins.canRun("canvas.group"))
      sdk.editor.plugins.run("canvas.group");
  }
  function runUngroupCommand(id?: string) {
    if (sdk.editor.plugins.canRun("canvas.ungroup", id))
      sdk.editor.plugins.run("canvas.ungroup", id);
  }
  const undoCanvas = useCallback(() => {
    if (!integrationRef.current?.frozen) {
      preserveHistoryFocus();
      sdk.editor.undo();
    }
  }, [sdk.editor, preserveHistoryFocus]);
  const redoCanvas = useCallback(() => {
    if (!integrationRef.current?.frozen) {
      preserveHistoryFocus();
      sdk.editor.redo();
    }
  }, [sdk.editor, preserveHistoryFocus]);
  const extensionNodes = sdk.editor.plugins.nodes;
  useSyncExternalStore(
    extensionNodes.subscribe,
    extensionNodes.getVersion,
    extensionNodes.getVersion,
  );
  const { pluginHost, renderPluginPanel, buildNodeToolbarItems } =
    usePluginHost({
      editor: sdk.editor,
      theme,
      nodesRef,
      connectionsRef,
      viewportRef,
      setNodes,
      setDialogNodeId,
    });
  const showError = message.error;
  const navigate = useCallback(
    (href: string) => {
      if (integrationRef.current.canNavigate) router.push(href);
      else showError("请先保存画布或处理待确认的命令");
    },
    [router, showError],
  );
  const goHome = useCallback(() => navigate("/"), [navigate]);
  const createAndOpenProject = useCallback(
    () => navigate("/assets?view=canvas"),
    [navigate],
  );
  const handleBackgroundPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        event.button !== 0 ||
        selectionGestureRef.current ||
        nodeDragRef.current
      )
        return;
      setContextMenu(null);
      setNodeCreatePosition(null);
      setHoveredNodeId(null);
      setDialogNodeId(null);
      if (
        pendingConnectionCreateRef.current ||
        connectingParamsRef.current?.tap
      )
        cancelPendingConnectionCreate();
      const world = screenToCanvas(event.clientX, event.clientY);
      const nextSelectionBox = {
        startWorldX: world.x,
        startWorldY: world.y,
        currentWorldX: world.x,
        currentWorldY: world.y,
        additive: event.shiftKey,
        initialSelectedNodeIds: Array.from(selectedNodeIdsRef.current),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      selectionGestureRef.current = {
        target: event.currentTarget,
        pointerID: event.pointerId,
        box: nextSelectionBox,
        initialConnectionID: selectedConnectionId,
      };
      setSelectionBox(nextSelectionBox);
      if (!event.shiftKey) {
        setSelectedNodeIds(new Set());
      }

      setSelectedConnectionId(null);
    },
    [
      cancelPendingConnectionCreate,
      screenToCanvas,
      selectedConnectionId,
      setSelectedNodeIds,
    ],
  );

  // Selection-only logic shared by the bubbling drag entry point and outer capture handler.
  // Returns the single target ID after the click, or null for multi-selection or deselection, to sync the toolbar.
  const selectNodeByEvent = useCallback(
    (
      event: Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">,
      nodeId: string,
    ) => {
      const nextSelected = new Set(selectedNodeIdsRef.current);
      if (event.shiftKey || event.metaKey || event.ctrlKey) {
        if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
        else nextSelected.add(nodeId);
      } else if (!nextSelected.has(nodeId)) {
        nextSelected.clear();
        nextSelected.add(nodeId);
      }
      setSelectedNodeIds(nextSelected);
      const soloId =
        nextSelected.size === 1 && nextSelected.has(nodeId) ? nodeId : null;
      return { nextSelected, soloId };
    },
    [setSelectedNodeIds],
  );

  // The capture handler selects for inner controls. Only the same native event
  // may use that selection to start a drag in the bubbling handler.
  const pendingSelectionRef = useRef<{
    event: PointerEvent;
    nodes: Set<string>;
  } | null>(null);
  const handleNodeSelectCapture = useCallback(
    (event: ReactPointerEvent, nodeId: string) => {
      if (
        event.button !== 0 ||
        nodeDragRef.current ||
        selectionGestureRef.current
      )
        return;
      const element = event.target instanceof Element ? event.target : null;
      if (
        !element ||
        !event.currentTarget.contains(element) ||
        element.closest(
          "[data-canvas-connection-handle],[data-canvas-resize-handle]",
        )
      )
        return;
      const current = connectingParamsRef.current;
      if (current?.tap) {
        event.preventDefault();
        event.stopPropagation();
        connectNodes(current, nodeId);
        setConnecting(null);
        return;
      }
      setContextMenu(null);
      setHoveredNodeId(null);
      setSelectedConnectionId(null);
      if (isMobile) setDialogNodeId((open) => (open === nodeId ? open : null));
      const { nextSelected } = selectNodeByEvent(event, nodeId);
      pendingSelectionRef.current = {
        event: event.nativeEvent,
        nodes: nextSelected,
      };
    },
    [connectNodes, isMobile, selectNodeByEvent, setConnecting],
  );

  const handleNodePointerDown = useCallback(
    (event: ReactPointerEvent, nodeId: string) => {
      event.stopPropagation();
      const target = event.target;
      if (
        event.button !== 0 ||
        nodeDragRef.current ||
        selectionGestureRef.current ||
        (integrationRef.current?.frozen &&
          !integrationRef.current.openingMove) ||
        !containerRef.current ||
        !(target instanceof Element) ||
        !event.currentTarget.contains(target) ||
        target.closest(
          "input,textarea,select,a,[contenteditable='true'],[data-canvas-no-pan]",
        )
      )
        return;
      if (focusAnimRef.current) {
        cancelAnimationFrame(focusAnimRef.current);
        focusAnimRef.current = null;
      }
      // Another press may arrive before React paints the previous release.
      const currentNodes = currentGraph().nodes;
      const selected = pendingSelectionRef.current;
      const nextSelected =
        selected?.event === event.nativeEvent
          ? selected.nodes
          : selectNodeByEvent(event, nodeId).nextSelected;
      pendingSelectionRef.current = null;
      const dragIds = canvasSubtreeIDs(currentNodes, nextSelected);
      if (
        integrationRef.current?.activityControls?.current?.blocked(
          dragIds,
          "geometry",
        )
      )
        return;
      const scene = sceneController.current;
      if (!scene) return;
      target.setPointerCapture(event.pointerId);
      const session = scene.beginTranslation({
        container: containerRef.current,
        nodes: currentNodes,
        layout: layoutRef,
        movedIds: dragIds,
        start: { x: event.clientX, y: event.clientY },
        scale: viewportRef.current.k,
        snap: snapToGridRef.current,
        onEnd: () => setDropTargetGroupId(null),
        onPreview(positions, nodes) {
          integrationRef.current?.onMovePreview?.(positions);
          const layout = layoutRef.current;
          const groups = (
            layout.nodes === nodes ? layout.groups : nodes
          ).filter(
            (node) =>
              node.type === CanvasNodeType.Group && !dragIds.has(node.id),
          );
          if (!groups.length) {
            setDropTargetGroupId(null);
            return;
          }
          const moving =
            layout.nodes === nodes
              ? layout.select(dragIds)
              : nodes.filter((node) => dragIds.has(node.id));
          const target = findGroupDropTarget(dragIds, [
            ...groups,
            ...applyCanvasDragPositions(moving, positions),
          ]);
          setDropTargetGroupId(target?.id ?? null);
        },
      });
      nodeDragRef.current = {
        target,
        pointerID: event.pointerId,
        awaitingMousePress: event.pointerType === "mouse",
        session,
        writeBase: integrationRef.current?.getWriteBase?.(),
      };

      setDraggingNodeIds(dragIds);
    },
    [currentGraph, selectNodeByEvent],
  );

  const pressOverview = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (event.button !== 0) return;
      const { x, y } = screenToCanvas(event.clientX, event.clientY);
      const hits = spatialIndex.query({
        left: x - 0.1,
        top: y - 0.1,
        right: x + 0.1,
        bottom: y + 0.1,
      });
      const node = hits.findLast(
        (n) =>
          !hiddenContainerMembers.has(n.id) &&
          n.position.x <= x &&
          n.position.x + n.width >= x &&
          n.position.y <= y &&
          n.position.y + n.height >= y,
      );
      if (!node) return;
      event.stopPropagation();
      if (integrationRef.current?.frozen) {
        focusNode(node.id);
        return;
      }
      handleNodeSelectCapture(event, node.id);
      if (!event.defaultPrevented) handleNodePointerDown(event, node.id);
    },
    [
      screenToCanvas,
      spatialIndex,
      hiddenContainerMembers,
      focusNode,
      handleNodeSelectCapture,
      handleNodePointerDown,
    ],
  );
  const endNodeDrag = useCallback(() => {
    const drag = nodeDragRef.current;
    if (!drag) return null;
    nodeDragRef.current = null;
    window.clearTimeout(drag.releaseTimer);
    releaseCanvasPointer(drag);

    setDraggingNodeIds(null);
    setMovingNodes(false);
    setDropTargetGroupId(null);
    return drag;
  }, []);

  const cancelNodeDrag = useCallback(
    (ignoreNativeClick = true) => {
      const drag = endNodeDrag();
      if (!drag) return false;
      if (drag.releaseTimer !== undefined)
        releasePressedPointer(drag.pointerID);
      if (ignoreNativeClick) ignorePressClick(drag.pointerID, drag.target);
      drag.session.cancel();
      return true;
    },
    [endNodeDrag, ignorePressClick, releasePressedPointer],
  );

  const handleDragMultiClick = useCallback(
    (event: ReactMouseEvent) => {
      // A rapid re-grab can carry the same click count as a double-click.
      // Keep pointer capture until the release coordinates disambiguate it.
      const drag = nodeDragRef.current;
      if (
        event.button !== 0 ||
        !drag?.awaitingMousePress ||
        drag.target !== event.target
      )
        return;
      drag.awaitingMousePress = false;
      drag.repeatedPress = event.detail > 1 && !wasClickRejected(event.target);
    },
    [wasClickRejected],
  );

  const finishNodeDrag = useCallback(
    (event: PointerEvent) => {
      if (nodeDragRef.current?.pointerID !== event.pointerId) return;
      const drag = endNodeDrag();
      if (!drag) return;
      const { session } = drag;
      const positions = session.finish(
        { x: event.clientX, y: event.clientY },
        viewportRef.current.k,
        snapToGridRef.current,
      );
      // Only a stationary press may participate in a native double click.
      if (!positions && drag.repeatedPress) return;
      const wasClick = !positions && session.initialPositions.size === 1;
      const clickedNodeId = session.initialPositions.keys().next().value;
      const movedIds = session.movedIds;
      releasedDragSessionRef.current = positions ? session : null;

      if (positions) {
        // The drag threshold has already been crossed. A compatibility click
        // must never reopen an editor or roll back a committed translation.
        ignorePressClick(drag.pointerID, drag.target);
        const accepted = setNodes((prev) => {
          const layout = layoutRef.current;
          const moved = applyCanvasDragPositions(prev, positions, layout);
          if (
            layout.nodes === prev &&
            !layout.groups.length &&
            !layout.groupChildCountById.size
          )
            return moved;
          const targetGroup = findGroupDropTarget(movedIds, moved);
          if (targetGroup)
            return snapNodesIntoGroup(movedIds, moved, targetGroup);
          return moved.map((node) => {
            if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group)
              return node;
            if (node.metadata?.groupId && movedIds.has(node.metadata.groupId))
              return node;
            const groupId = findContainingGroupId(node, moved);
            if (node.metadata?.groupId === groupId) return node;
            return { ...node, metadata: { ...node.metadata, groupId } };
          });
        }, drag.writeBase);
        if (!accepted) {
          warn(CANVAS_ADMISSION_RETRY_MESSAGE);
          return;
        }
        // Publish while this release still owns the coordinates. A remote
        // layout effect or a new press can precede the passive change effect.
        const integration = integrationRef.current;
        if (
          integration &&
          !composingElement.current &&
          !resizedNodeIds.current.size &&
          pressedCanvasPointers.current.size <= 1
        ) {
          const state = {
            ...integration.initialState,
            nodes: currentGraph().nodes,
            connections: currentGraph().connections,
          };
          const base = pendingWriteBase.current;
          pendingWriteBase.current = undefined;
          publishedMove.current = state;
          integration.onChange(state, true, undefined, base, movedIds);
        }
      }

      if (wasClick && clickedNodeId) {
        if (
          drag.target.closest("[data-canvas-overview]") &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey
        ) {
          focusNode(clickedNodeId);
          return;
        }
        const clickedNode = nodesRef.current.find(
          (node) => node.id === clickedNodeId,
        );
        const clickedDefinition = clickedNode
          ? getNodeDefinition(clickedNode.type)
          : undefined;
        if (clickedDefinition?.hidePanel) {
          // Clicking a display-only plugin node selects it without opening a lower panel.
          setDialogNodeId((current) =>
            current === clickedNodeId ? current : null,
          );
        } else if (!isMobile && clickedNode?.type !== CanvasNodeType.Group) {
          // A pointer click opens in place. Only explicit navigation moves the viewport.
          framedPanel.current = clickedNodeId;
          setDialogNodeId(clickedNodeId);
        }
      }
    },
    [
      currentGraph,
      endNodeDrag,
      focusNode,
      ignorePressClick,
      isMobile,
      setNodes,
      warn,
    ],
  );

  const handleNodeResize = useCallback(
    (
      nodeId: string,
      rect: CanvasResizeRect,
      writeBase?: CanvasWriteBaseline,
    ) => {
      if (hasGraphGesture() || viewportPointerOwner.current) return;
      // Pointer resizes were admitted on press. Check keyboard resizes here.
      if (
        !writeBase &&
        integrationRef.current?.activityControls?.current?.blocked(
          new Set([nodeId]),
          "geometry",
        )
      )
        return;
      const current = currentGraph().nodes.find((node) => node.id === nodeId);
      if (!current || nodeHasResizeGeometry(current, rect)) return;
      const resizeIDs = resizedNodeIds.current;
      const alreadyPending = resizeIDs.has(nodeId);
      if (integrationRef.current) resizeIDs.add(nodeId);
      const accepted = setNodes(
        (prev) =>
          prev.map((node) =>
            node.id === nodeId ? applyCanvasNodeResize(node, rect) : node,
          ),
        writeBase,
      );
      if (!accepted) {
        if (!alreadyPending) resizeIDs.delete(nodeId);
        warn(CANVAS_ADMISSION_RETRY_MESSAGE);
      }
    },
    [currentGraph, hasGraphGesture, setNodes, warn],
  );

  const startNodeResize = useCallback(
    (
      event: ReactPointerEvent<HTMLButtonElement>,
      nodeId: string,
      handle: CanvasResizeHandle,
    ) => {
      event.preventDefault();
      if (
        viewportPointerOwner.current ||
        hasGraphGesture() ||
        integrationRef.current?.frozen
      )
        return;
      const node = currentGraph().nodes.find((item) => item.id === nodeId);
      if (
        !node ||
        integrationRef.current?.activityControls?.current?.blocked(
          new Set([nodeId]),
          "geometry",
        )
      )
        return;
      if (!admitGraph(currentGraph().nodes, currentGraph().connections)) {
        warn(CANVAS_ADMISSION_RETRY_MESSAGE);
        return;
      }
      const target = event.currentTarget;
      target.setPointerCapture(event.pointerId);
      const initial = canvasNodeResizeRect(node);
      nodeResizeRef.current = {
        target,
        pointerID: event.pointerId,
        nodeId,
        nodeType: node.type,
        handle,
        start: screenToCanvas(event.clientX, event.clientY),
        initial,
        ratio: getNodeResizeRatio(node),
        preview: initial,
        frame: null,
        writeBase: integrationRef.current?.getWriteBase?.(),
      };
      setNodeResizePreview({ nodeId, rect: initial });
    },
    [admitGraph, currentGraph, hasGraphGesture, screenToCanvas, warn],
  );

  const endNodeResize = useCallback(() => {
    const gesture = nodeResizeRef.current;
    if (!gesture) return null;
    nodeResizeRef.current = null;
    if (gesture.frame !== null) cancelAnimationFrame(gesture.frame);
    releaseCanvasPointer(gesture);
    setNodeResizePreview(null);
    return gesture;
  }, []);

  const cancelNodeResize = useCallback(
    (ignoreNativeClick = true) => {
      const gesture = endNodeResize();
      if (!gesture) return false;
      if (ignoreNativeClick)
        ignorePressClick(gesture.pointerID, gesture.target);
      return true;
    },
    [endNodeResize, ignorePressClick],
  );

  const finishNodeResize = useCallback(
    (event: PointerEvent) => {
      if (nodeResizeRef.current?.pointerID !== event.pointerId) return;
      const gesture = endNodeResize();
      if (
        gesture?.target.isConnected &&
        currentGraph().nodes.some((node) =>
          gesture.writeBase !== undefined
            ? node.id === gesture.nodeId && node.type === gesture.nodeType
            : nodeMatchesResize(node, gesture),
        )
      ) {
        handleNodeResize(
          gesture.nodeId,
          resolveNodeResize(
            gesture,
            screenToCanvas(event.clientX, event.clientY),
          ),
          gesture.writeBase,
        );
      }
    },
    [currentGraph, endNodeResize, handleNodeResize, screenToCanvas],
  );

  useLayoutEffect(() => {
    if (documentIntegration?.frozen && !documentIntegration.openingMove)
      cancelNodeDrag();
  }, [
    cancelNodeDrag,
    documentIntegration?.frozen,
    documentIntegration?.openingMove,
  ]);

  useLayoutEffect(() => {
    const gesture = nodeResizeRef.current;
    if (
      gesture &&
      (documentIntegration?.frozen ||
        referencePickerNodeId ||
        !gesture.target.isConnected ||
        !nodes.some((node) =>
          gesture.writeBase !== undefined
            ? node.id === gesture.nodeId && node.type === gesture.nodeType
            : nodeMatchesResize(node, gesture),
        ))
    )
      cancelNodeResize();
  }, [
    cancelNodeResize,
    documentIntegration?.frozen,
    nodes,
    referencePickerNodeId,
  ]);

  const moveConnectionDrag = useEffectEvent(
    (event: PointerEvent, drag: CanvasConnectionDrag) => {
      const connection = connectingParamsRef.current;
      if (!connection) return;
      const next = updateConnectionGesture(drag.start, {
        x: event.clientX,
        y: event.clientY,
      });
      if (!next.dragged) return;
      if (!drag.start.dragged) setConnectionDragging(true);
      drag.start = next;
      const dropTarget = isConnectionDropSurface(
        containerRef.current,
        event.clientX,
        event.clientY,
      )
        ? getConnectionDropTarget(event.clientX, event.clientY, connection)
        : null;
      connectionTargetNodeIdRef.current = dropTarget?.nodeId ?? null;
      setConnectionTargetNodeId(dropTarget?.nodeId ?? null);
      setConnectionTargetAttraction(dropTarget?.attraction ?? 1);
      setMouseWorld(screenToCanvas(event.clientX, event.clientY));
    },
  );

  const updateSelectionBox = useCallback(
    (event: PointerEvent) => {
      const gesture = selectionGestureRef.current;
      if (!gesture || gesture.pointerID !== event.pointerId) return;
      const currentSelection = gesture.box;
      const world = screenToCanvas(event.clientX, event.clientY);
      if (
        world.x === currentSelection.currentWorldX &&
        world.y === currentSelection.currentWorldY
      )
        return;
      const bounds = canvasBoundsBetween(
        { x: currentSelection.startWorldX, y: currentSelection.startWorldY },
        world,
      );
      const nextSelected = new Set<string>(
        currentSelection.additive
          ? currentSelection.initialSelectedNodeIds
          : [],
      );

      const nodes = nodesRef.current;
      const layout = layoutRef.current;
      const hidden =
        layout.nodes === nodes
          ? layout.hiddenContainerMembers
          : hiddenContainerMemberIDs(nodes);
      const inside =
        layout.nodes === nodes &&
        bounds.left < bounds.right &&
        bounds.top < bounds.bottom
          ? layout.query(bounds)
          : nodes.filter((node) =>
              canvasBoundsIntersect(bounds, canvasNodeBounds(node)),
            );
      for (const node of inside)
        if (!hidden.has(node.id)) nextSelected.add(node.id);

      const nextSelectionBox = {
        ...currentSelection,
        currentWorldX: world.x,
        currentWorldY: world.y,
      };
      gesture.box = nextSelectionBox;
      setSelectionBox(nextSelectionBox);
      setSelectedNodeIds(nextSelected);
    },
    [screenToCanvas, setSelectedNodeIds],
  );

  const finishConnectionDrag = useEffectEvent((event: PointerEvent) => {
    const drag = connectionDragRef.current;
    if (!drag || drag.pointerID !== event.pointerId) return;
    const currentConnection = connectingParamsRef.current;
    if (
      !currentConnection ||
      !drag.target.isConnected ||
      integrationRef.current?.frozen ||
      hasCanvasOverlay(drag.target.ownerDocument)
    ) {
      cancelConnectionDrag();
      return;
    }
    connectionDragRef.current = null;
    releaseCanvasPointer(drag);
    const cancelDrop = () => {
      setConnecting(null);
      setSelectedConnectionId(drag.initialConnectionId);
    };
    const world = screenToCanvas(event.clientX, event.clientY);
    // A plus click opens creation even when another node lies behind the port.
    if (
      !updateConnectionGesture(drag.start, {
        x: event.clientX,
        y: event.clientY,
      }).dragged
    ) {
      openConnectionCreate(currentConnection, world, "adjacent");
      return;
    }
    if (
      !isConnectionDropSurface(
        containerRef.current,
        event.clientX,
        event.clientY,
      )
    ) {
      cancelDrop();
      return;
    }
    const dropTarget = getConnectionDropTarget(
      event.clientX,
      event.clientY,
      currentConnection,
    );
    if (dropTarget.nodeId) {
      const sourceIds = connectionSourceNodeIdsRef.current;
      const targetType = nodesRef.current.find(
        (node) => node.id === dropTarget.nodeId,
      )?.type;
      if (
        sourceIds.length > 1 &&
        integrationRef.current &&
        (isCanvasDomainTarget(targetType ?? "") ||
          (targetType === "audio" && !!integrationRef.current.audioConnections))
      ) {
        connectDomainNodes(sourceIds, dropTarget.nodeId);
      } else if (sourceIds.length > 1 && integrationRef.current) {
        try {
          applyConnectionGraph(
            connectCanvasDocumentSources(
              {
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                backgroundMode,
                showImageInfo,
                viewport: viewportRef.current,
              },
              sourceIds,
              dropTarget.nodeId,
            ),
          );
        } catch (error) {
          notifyError(error, "无法关联选中节点");
        }
      } else connectNodes(currentConnection, dropTarget.nodeId);
      setConnecting(null);
    } else if (dropTarget.isNearNode) {
      if (dropTarget.error) notifyError(dropTarget.error, "无法关联选中节点");
      cancelDrop();
    } else {
      setMouseWorld(world);
      openConnectionCreate(currentConnection, world);
    }
  });

  useEffect(() => {
    const awaitNodeRelease = (event: PointerEvent) => {
      const drag = nodeDragRef.current;
      if (!drag || drag.pointerID !== event.pointerId) return;
      drag.releaseTimer ??= window.setTimeout(() => {
        if (nodeDragRef.current === drag) cancelNodeDrag(false);
      }, MISSING_NODE_RELEASE_MS);
    };
    const handlePointerDown = (event: PointerEvent) => {
      const drag = nodeDragRef.current;
      if (
        drag?.pointerID === event.pointerId &&
        drag.releaseTimer !== undefined
      )
        cancelNodeDrag(false);
    };
    const handlePointerMove = (event: PointerEvent) => {
      const drag = nodeDragRef.current;
      const resize = nodeResizeRef.current;
      const connection = connectionDragRef.current;
      if (connection?.pointerID === event.pointerId) {
        if (event.buttons === 0) cancelConnectionDrag(false);
        else moveConnectionDrag(event, connection);
      } else if (resize?.pointerID === event.pointerId) {
        if (event.buttons === 0) cancelNodeResize(false);
        else {
          resize.preview = resolveNodeResize(
            resize,
            screenToCanvas(event.clientX, event.clientY),
          );
          resize.frame ??= requestAnimationFrame(() => {
            resize.frame = null;
            setNodeResizePreview({
              nodeId: resize.nodeId,
              rect: resize.preview,
            });
          });
        }
      } else if (drag?.pointerID === event.pointerId) {
        drag.awaitingMousePress = false;
        if (event.buttons === 0) return awaitNodeRelease(event);
        const moved = drag.session.hasMoved;
        drag.session.move(
          { x: event.clientX, y: event.clientY },
          viewportRef.current.k,
          snapToGridRef.current,
        );
        if (!moved && drag.session.hasMoved) setMovingNodes(true);
      } else if (selectionGestureRef.current?.pointerID === event.pointerId) {
        if (event.buttons === 0)
          cancelSelectionBox({ ignoreNativeClick: false });
        else updateSelectionBox(event);
      }
      if (event.buttons === 0) {
        releasePressedPointer(event.pointerId);
        finishPressClick(event.pointerId);
      }
    };
    const handlePointerUp = (event: PointerEvent) => {
      finishConnectionDrag(event);
      finishNodeResize(event);
      finishNodeDrag(event);
      if (selectionGestureRef.current?.pointerID === event.pointerId) {
        updateSelectionBox(event);
        endSelectionBox();
      }
      finishPressClick(event.pointerId);
      releasePressedPointer(event.pointerId);
    };
    const cancelPointer = (event: PointerEvent) => {
      const physicalCancel = event.type === "pointercancel";
      if (physicalCancel) clearPressClick(event.pointerId);
      const ownsEvent = (owner: CanvasPointerCapture | null) =>
        !!owner &&
        owner.pointerID === event.pointerId &&
        (physicalCancel ||
          owner.target === event.target ||
          !owner.target.isConnected);
      if (ownsEvent(nodeDragRef.current)) {
        if (!physicalCancel && event.buttons === 0)
          return awaitNodeRelease(event);
        cancelNodeDrag(!physicalCancel);
      }
      if (ownsEvent(nodeResizeRef.current)) cancelNodeResize(!physicalCancel);
      if (ownsEvent(connectionDragRef.current))
        cancelConnectionDrag(!physicalCancel);
      if (ownsEvent(selectionGestureRef.current))
        cancelSelectionBox({ ignoreNativeClick: !physicalCancel });
      if (
        physicalCancel &&
        !nodeDragRef.current &&
        !nodeResizeRef.current &&
        !selectionGestureRef.current &&
        connectingParamsRef.current?.tap &&
        !pendingConnectionCreateRef.current
      )
        setConnecting(null);
      if (physicalCancel) releasePressedPointer(event.pointerId);
    };
    const cancelGraphGestures = () => {
      cancelNodeDrag();
      cancelNodeResize();
      cancelSelectionBox();
      cancelConnectionDrag();
    };
    const handleBlur = () => {
      cancelGraphGestures();
      if (
        connectingParamsRef.current?.tap &&
        !pendingConnectionCreateRef.current
      )
        setConnecting(null);
      pressedCanvasPointers.current.clear();
      setSelectionBeforePress(null);
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (
        !(event.target instanceof Node) ||
        containerRef.current?.contains(event.target)
      )
        return;
      cancelGraphGestures();
    };
    const handleFocusOut = (event: FocusEvent) => {
      // A selected node can briefly lose focus to the document while its
      // controls change. Outside focusin and window blur still cancel.
      if (nodeDragRef.current && event.relatedTarget === null) return;
      const viewport = containerRef.current;
      if (
        viewport &&
        event.target instanceof Node &&
        viewport.contains(event.target) &&
        (!(event.relatedTarget instanceof Node) ||
          !viewport.contains(event.relatedTarget))
      )
        cancelGraphGestures();
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("pointercancel", cancelPointer, true);
    window.addEventListener("lostpointercapture", cancelPointer, true);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focusin", handleFocusIn);
    window.addEventListener("focusout", handleFocusOut, true);
    window.addEventListener("pointermove", handlePointerMove, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", cancelPointer, true);
      window.removeEventListener("lostpointercapture", cancelPointer, true);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("focusout", handleFocusOut, true);
      window.removeEventListener("pointermove", handlePointerMove, true);
    };
  }, [
    cancelConnectionDrag,
    cancelNodeDrag,
    cancelNodeResize,
    cancelSelectionBox,
    clearPressClick,
    endSelectionBox,
    finishNodeDrag,
    finishNodeResize,
    finishPressClick,
    releasePressedPointer,
    screenToCanvas,
    setConnecting,
    updateSelectionBox,
  ]);

  const createTextNodeFromClipboard = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return false;

      const center = getCanvasCenter();
      const node = {
        ...createCanvasNode(CanvasNodeType.Text, center, {
          content: trimmed,
          status: NODE_STATUS_SUCCESS,
        }),
        title: trimmed.slice(0, 32) || "剪切板文本",
      };

      node.position = placeCanvasNode(center, node, currentGraph().nodes);
      if (!setNodes((prev) => [...prev, node])) return false;
      revealCreatedNodes([node]);
      setSelectedNodeIds(new Set([node.id]));
      setSelectedConnectionId(null);
      setContextMenu(null);
      setDialogNodeId(node.id);
      return true;
    },
    [
      getCanvasCenter,
      currentGraph,
      setNodes,
      revealCreatedNodes,
      setSelectedNodeIds,
    ],
  );

  const pasteSystemClipboard = useCallback(async () => {
    if (!navigator.clipboard) return;

    const items = await navigator.clipboard.read();
    const imageItem = items.find((item) =>
      item.types.some((type) => type.startsWith("image/")),
    );
    if (imageItem) {
      message.info("请通过素材上传图片");
      return;
    }

    const text = await navigator.clipboard.readText();
    if (createTextNodeFromClipboard(text))
      message.success("已从剪切板添加文本");
  }, [createTextNodeFromClipboard, message]);

  // The document-level toast shortcut also consumes Escape. A gesture
  // owning the pointer must cancel before a later pointerup can commit it.
  const cancelGesture = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.repeat &&
      !isImeComposing(event) &&
      !hasCanvasOverlay(document) &&
      (cancelNodeDrag() ||
        cancelNodeResize() ||
        cancelConnectionDrag() ||
        cancelSelectionBox())
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!isCanvasShortcut(event)) return;

    const key = event.key.toLowerCase();
    const isModifierShortcut = event.metaKey || event.ctrlKey;
    if (isModifierShortcut && !event.altKey && (key === "z" || key === "y"))
      preserveHistoryFocus();
    if (editorShortcut(sdk.editor, event)) return;

    if (
      event.shiftKey &&
      !isModifierShortcut &&
      !event.altKey &&
      ["Digit1", "Digit2"].includes(event.code)
    ) {
      event.preventDefault();
      if (event.code === "Digit1") resetViewport();
      else fitSelection();
      return;
    }
    if (
      isModifierShortcut &&
      !event.altKey &&
      ["0", "1", "=", "+", "-"].includes(key)
    ) {
      event.preventDefault();
      if (key === "0") resetViewport();
      else if (key === "1") setZoomScale(1);
      else
        setZoomScale(
          viewportRef.current.k *
            (key === "-" ? 1 / CANVAS_ZOOM_STEP : CANVAS_ZOOM_STEP),
        );
      return;
    }

    if (integrationRef.current?.frozen) return;
    if (
      key === "tab" &&
      !isModifierShortcut &&
      !event.altKey &&
      !event.shiftKey &&
      event.target === containerRef.current
    ) {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        event.preventDefault();
        setNodeCreatePosition(
          screenToCanvas(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          ),
        );
      }
      return;
    }

    if (isModifierShortcut && !event.altKey && key === "a") {
      endSelectionBox();
      event.preventDefault();
      const hidden = hiddenContainerMemberIDs(nodesRef.current);
      setSelectedNodeIds(
        new Set(
          nodesRef.current
            .filter((node) => !hidden.has(node.id))
            .map((node) => node.id),
        ),
      );
      setSelectedConnectionId(null);
      setContextMenu(null);
      return;
    }

    if (isModifierShortcut && !event.altKey && key === "v") {
      event.preventDefault();
      void pasteSystemClipboard().catch((error) =>
        notifyError(error, "粘贴失败"),
      );
      return;
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (selectedNodeIdsRef.current.size) {
        deleteNodes(new Set(selectedNodeIdsRef.current));
      } else if (selectedConnectionId) {
        deleteConnection(selectedConnectionId);
      }
    }

    if (event.key === "Escape") {
      setSelectedNodeIds(new Set());
      setSelectedConnectionId(null);
      setContextMenu(null);
      setNodeCreatePosition(null);
      setConnecting(null);
      setHoveredNodeId(null);
      setDialogNodeId(null);
      setInfoNodeId(null);
      setImageDerivation(null);
      setPendingConnectionCreate(null);
    }
  });

  // Keep capture and bubble order stable while selection and history change.
  useEffect(() => {
    const capture = (event: KeyboardEvent) => cancelGesture(event);
    const bubble = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", bubble);
    return () => {
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", bubble);
    };
  }, []);

  const handleConnectStart = useCallback(
    (
      event: CanvasConnectionActivation,
      nodeId: string,
      handleType: "source" | "target",
      sourceNodeIds: string[] = [],
    ) => {
      if (
        event.button !== 0 ||
        viewportPointerOwner.current ||
        hasGraphGesture() ||
        integrationRef.current?.frozen ||
        hasCanvasOverlay(event.currentTarget.ownerDocument)
      )
        return;
      if (
        !admitCanvasConnectionGraph(integrationRef.current, {
          nodes: nodesRef.current,
          connections: connectionsRef.current,
        })
      ) {
        warn("请先完成素材上传或恢复当前画布编辑");
        return;
      }
      event.preventDefault();
      containerRef.current?.focus({ preventScroll: true });
      const pressed = "pointerId" in event;
      const keyboard = !pressed && event.detail === 0;
      const tap = !pressed && !keyboard;
      const previous = connectingParamsRef.current;
      if (tap && previous?.tap) {
        connectNodes(previous, nodeId);
        setConnecting(null);
        return;
      }
      const rect =
        keyboard || tap ? event.currentTarget.getBoundingClientRect() : null;
      const point = rect
        ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        : { x: event.clientX, y: event.clientY };
      const connection = { nodeId, handleType, tap };
      if (tap) setDialogNodeId(null);
      const world = screenToCanvas(point.x, point.y);
      setMouseWorld(world);
      setConnecting(connection);
      if (pressed) {
        event.currentTarget.setPointerCapture(event.pointerId);
        connectionDragRef.current = {
          pointerID: event.pointerId,
          target: event.currentTarget,
          start: { ...point, dragged: false },
          initialConnectionId: selectedConnectionId,
        };
      }
      connectionSourceNodeIdsRef.current = [...sourceNodeIds];
      setConnectionSourceNodeIds([...sourceNodeIds]);
      connectionPreviewCacheRef.current = null;
      if (keyboard) openConnectionCreate(connection, world, "adjacent");
      connectionTargetNodeIdRef.current = null;
      setConnectionTargetNodeId(null);
      setSelectedConnectionId(null);
    },
    [
      connectNodes,
      hasGraphGesture,
      openConnectionCreate,
      screenToCanvas,
      selectedConnectionId,
      setConnecting,
      warn,
    ],
  );

  const toggleNodeFreeResize = useCallback(
    (nodeId: string) => {
      setNodes((prev) =>
        prev.map((node) => {
          if (node.id !== nodeId) return node;
          const freeResize = !node.metadata?.freeResize;
          if (freeResize || node.type !== CanvasNodeType.Image)
            return { ...node, metadata: { ...node.metadata, freeResize } };
          const ratio = canvasNodeAspectRatio(node);
          const height = node.width / ratio;
          return {
            ...node,
            height,
            position: {
              x: node.position.x,
              y: node.position.y + node.height / 2 - height / 2,
            },
            metadata: { ...node.metadata, freeResize },
          };
        }),
      );
    },
    [setNodes],
  );

  const updateStickyNote = useCallback(
    (nodeId: string, patch: NoteSetting) => {
      if (integrationRef.current?.frozen) return;
      setNodes((current) =>
        current.map((node) =>
          node.id === nodeId && node.type === stickyNoteType
            ? changeStickyNote(node, patch)
            : node,
        ),
      );
    },
    [setNodes],
  );

  const handleNodeContentChange = useCallback(
    (nodeId: string, content: string, document?: RichTextDocument) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                metadata: {
                  ...node.metadata,
                  content,
                  richText: document,
                  texts: node.metadata?.texts?.map((text) =>
                    text.id ===
                    (node.metadata?.primaryTextId ??
                      node.metadata?.texts?.[0]?.id)
                      ? { ...text, content, richText: document }
                      : text,
                  ),
                },
              }
            : node,
        ),
      );
    },
    [setNodes],
  );

  const handleNodeTitleChange = useCallback(
    (nodeId: string, title: string, writeBase?: CanvasWriteBaseline) => {
      setNodes(
        (prev) =>
          prev.map((node) => (node.id === nodeId ? { ...node, title } : node)),
        writeBase,
      );
    },
    [setNodes],
  );

  const handleColorTagChange = useCallback(
    (nodeIds: Set<string>, tag: CanvasColorTag | null) => {
      if (integrationRef.current?.frozen) return;
      setNodes((previous) => changeCanvasColorTags(previous, nodeIds, tag));
    },
    [setNodes],
  );
  const changeNodeColorTag = useCallback(
    (id: string, tag: CanvasColorTag | null) =>
      handleColorTagChange(new Set([id]), tag),
    [handleColorTagChange],
  );
  const closeNodePanel = useCallback((id: string) => {
    setDialogNodeId((current) => (current === id ? null : current));
  }, []);
  const admitNodeContent = useCallback(
    (content: string, richText: RichTextDocument, id: string) =>
      admitGraph(
        currentGraph().nodes.map((node) =>
          node.id === id
            ? { ...node, metadata: { ...node.metadata, content, richText } }
            : node,
        ),
        currentGraph().connections,
      ),
    [admitGraph, currentGraph],
  );

  const toggleBatchExpanded = useCallback((nodeId: string) => {
    setExpandedBatchNodeIds((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const setBatchPrimary = useCallback(
    (nodeId: string, itemId: string) => {
      setNodes((prev) =>
        prev.map((node) => {
          if (node.id !== nodeId) return node;
          if (node.type === CanvasNodeType.Text) {
            const text = node.metadata?.texts?.find(
              (item) => item.id === itemId,
            );
            return text?.content
              ? {
                  ...node,
                  metadata: {
                    ...node.metadata,
                    content: text.content,
                    richText: text.richText,
                    primaryTextId: text.id,
                  },
                }
              : node;
          }
          const image = node.metadata?.images?.find(
            (item) => item.id === itemId,
          );
          if (!image?.content) return node;
          const edge = Math.max(node.width, node.height);
          const size = node.metadata?.freeResize
            ? { width: node.width, height: node.height }
            : fitNodeSize(image.naturalWidth, image.naturalHeight, edge, edge);
          return {
            ...node,
            documentData: node.documentData && {
              ...node.documentData,
              fileReferences: node.documentData.fileReferences
                ?.slice()
                .sort(
                  (a, b) =>
                    Number(b.referenceKey === image.id) -
                    Number(a.referenceKey === image.id),
                ),
            },
            position: {
              x: node.position.x + node.width / 2 - size.width / 2,
              y: node.position.y + node.height / 2 - size.height / 2,
            },
            ...size,
            metadata: {
              ...node.metadata,
              content: image.content,
              storageKey: image.storageKey,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
              bytes: image.bytes,
              mimeType: image.mimeType,
              primaryImageId: image.id,
            },
          };
        }),
      );
    },
    [setNodes],
  );

  const duplicateBatchImage = useCallback(
    (node: CanvasNodeData, imageId: string) => {
      const image = node.metadata?.images?.find((item) => item.id === imageId);
      if (!image?.content) return;
      const id = crypto.randomUUID();
      const file = node.documentData?.fileReferences?.find(
        (ref) => ref.referenceKey === imageId,
      );
      const edge = Math.max(node.width, node.height);
      const size = fitNodeSize(
        image.naturalWidth,
        image.naturalHeight,
        edge,
        edge,
      );
      const copy: CanvasNodeData = {
        id,
        type: CanvasNodeType.Image,
        title: node.title,
        position: adjacentNodePosition(node, size, true, currentGraph().nodes),
        ...size,
        metadata: {
          content: image.content,
          storageKey: image.storageKey,
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
          bytes: image.bytes,
          mimeType: image.mimeType,
          status: NODE_STATUS_SUCCESS,
          prompt: node.metadata?.prompt,
          generationType: node.metadata?.generationType,
          model: node.metadata?.model,
          size: node.metadata?.size,
          quality: node.metadata?.quality,
          background: node.metadata?.background,
          references: node.metadata?.references,
        },
      };
      if (file && node.documentData) {
        copy.documentData = {
          ...node.documentData,
          id,
          position: copy.position,
          ...size,
          fileReferences: [file],
        };
      }
      if (!setNodes((prev) => [...prev, copy])) return;
      setSelectedNodeIds(new Set([id]));
      setSelectedConnectionId(null);
      setDialogNodeId(id);
    },
    [currentGraph, setNodes, setSelectedNodeIds],
  );

  const handleNodePromptChange = useCallback(
    (nodeId: string, prompt: string) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === nodeId
            ? { ...node, metadata: { ...node.metadata, prompt } }
            : node,
        ),
      );
    },
    [setNodes],
  );

  const handleConfigNodeChange = useCallback(
    (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === nodeId ? applyNodeConfigPatch(node, patch) : node,
        ),
      );
    },
    [setNodes],
  );

  const selectedDownloadMembers = useCallback(
    (currentNodes: CanvasNodeData[], selectedIDs: Set<string>) => {
      const ids = canvasSubtreeIDs(currentNodes, selectedIDs);
      return currentNodes.filter(
        (node) => ids.has(node.id) && !containerKind(node),
      );
    },
    [],
  );
  const contextDownloadMembers =
    contextMenu?.type === "node"
      ? selectedDownloadMembers(nodes, selectedNodeIds)
      : [];
  const downloadSelection = useCallback(
    (selectedIDs: Set<string>) => {
      const members = selectedDownloadMembers(nodesRef.current, selectedIDs);
      void (async () => {
        if (!members.length) throw new Error("没有可下载节点");
        if (
          members.some(
            (node) => !["image", "video", "audio", "text"].includes(node.type),
          )
        )
          throw new Error("选区包含暂不支持下载的节点，请单独选择素材或文本");
        for (const node of members) {
          downloadAbort.signal.throwIfAborted();
          if (node.type === "text" && node.metadata?.richText)
            await downloadRichTextMarkdown(node.metadata.richText, node.title);
          else if (node.type === "text") {
            const { saveAs } = await import("file-saver");
            downloadAbort.signal.throwIfAborted();
            saveAs(
              new Blob([node.metadata?.content ?? ""], {
                type: "text/plain;charset=utf-8",
              }),
              `${node.title.replace(/[\\/:*?"<>|]/g, "_")}.txt`,
            );
          } else
            await downloadCanvasOriginal(
              node,
              documentIntegration?.projectId,
              undefined,
              downloadAbort.signal,
            );
        }
      })().catch((cause) => notifyError(cause, "选区下载未全部发起"));
    },
    [documentIntegration?.projectId, downloadAbort, selectedDownloadMembers],
  );

  const downloadNodeImage = useCallback(
    (node: CanvasNodeData) => {
      void downloadCanvasOriginal(
        node,
        documentIntegration?.projectId,
        undefined,
        downloadAbort.signal,
      ).catch((cause) => notifyError(cause, "素材下载尚未发起"));
    },
    [documentIntegration?.projectId, downloadAbort],
  );

  const downloadBatchImage = useCallback(
    (node: CanvasNodeData, imageId: string) => {
      const image = node.metadata?.images?.find((item) => item.id === imageId);
      if (!image?.content) return;
      void downloadCanvasOriginal(
        node,
        documentIntegration?.projectId,
        image.id,
        downloadAbort.signal,
      ).catch((cause) => notifyError(cause, "素材下载尚未发起"));
    },
    [documentIntegration?.projectId, downloadAbort],
  );

  const captureVideoNodeFrame = useCallback(
    async (nodeId: string, position: VideoFramePosition) => {
      setContextMenu(null);
      const node = nodesRef.current.find((item) => item.id === nodeId);
      const video = Array.from(
        containerRef.current!.querySelectorAll<HTMLVideoElement>(
          "video[data-canvas-video]",
        ),
      ).find((item) => item.dataset.canvasVideo === nodeId);
      if (
        node?.type !== CanvasNodeType.Video ||
        !node.metadata?.content ||
        !video
      )
        return message.error("无法截取该画面，请重试");
      try {
        const image = await uploadImage(
          await captureVideoFrame(
            node.metadata.content,
            position,
            video.currentTime,
          ),
        );
        const size = fitNodeSize(
          image.width,
          image.height,
          VIDEO_NODE_MAX_WIDTH,
          VIDEO_NODE_MAX_HEIGHT,
        );
        const id = nanoid();
        const child: CanvasNodeData = {
          id,
          type: CanvasNodeType.Image,
          title: `${node.title || "视频"} ${position === "first" ? "首帧" : position === "last" ? "尾帧" : "当前帧"}`,
          position: adjacentNodePosition(
            node,
            size,
            true,
            currentGraph().nodes,
          ),
          ...size,
          metadata: imageMetadata(image),
        };
        if (
          !appendGraph({
            nodes: [child],
            connections: [{ id: nanoid(), fromNodeId: node.id, toNodeId: id }],
          })
        )
          return;
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
        message.success("已生成图片节点");
      } catch {
        message.error("无法截取该画面，请重试");
      }
    },
    [message, currentGraph, appendGraph, setSelectedNodeIds],
  );

  const createImageReversePromptNodes = useCallback(
    (node: CanvasNodeData) => {
      if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
        message.warning("图片节点为空，无法反推提示词");
        return;
      }

      const gap = CANVAS_NODE_GAP;
      const textSpec = NODE_SPECS[CanvasNodeType.Text];
      const configSpec = NODE_SPECS[CanvasNodeType.Config];
      const bundleSize = {
        width: textSpec.width + gap + configSpec.width,
        height: Math.max(textSpec.height, configSpec.height),
      };
      const centerY = adjacentNodeCenter(
        node,
        bundleSize,
        true,
        currentGraph().nodes,
      ).y;
      const textNode = {
        ...createCanvasNode(
          CanvasNodeType.Text,
          {
            x: node.position.x + node.width + gap + textSpec.width / 2,
            y: centerY,
          },
          {
            content:
              "请根据参考图片反推一段适合用于 AI 生图的提示词。\n\n要求：\n1. 只输出提示词正文，不要解释。\n2. 覆盖主体、构图、风格、光线、色彩、材质、镜头和氛围。\n3. 尽量写成可直接用于生图模型的完整提示词。",
            prompt:
              "请根据参考图片反推一段适合用于 AI 生图的提示词。\n\n要求：\n1. 只输出提示词正文，不要解释。\n2. 覆盖主体、构图、风格、光线、色彩、材质、镜头和氛围。\n3. 尽量写成可直接用于生图模型的完整提示词。",
            status: NODE_STATUS_SUCCESS,
            fontSize: 13,
          },
        ),
        title: "提示词反推",
      };
      const configNode = {
        ...createCanvasNode(
          CanvasNodeType.Config,
          {
            x:
              textNode.position.x + textNode.width + gap + configSpec.width / 2,
            y: centerY,
          },
          {
            generationMode: "text",
            model:
              effectiveConfig.textModel ||
              effectiveConfig.model ||
              defaultConfig.textModel,
            count: 1,
            composerContent: `参考图片：@[node:${node.id}]\n任务说明：@[node:${textNode.id}]`,
          },
        ),
        title: "提示词反推配置",
      };

      if (
        !appendGraph({
          nodes: [textNode, configNode],
          connections: [
            { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id },
            { id: nanoid(), fromNodeId: textNode.id, toNodeId: configNode.id },
          ],
        })
      )
        return;
      revealCreatedNodes([textNode, configNode]);
      setSelectedNodeIds(new Set([configNode.id]));
      setSelectedConnectionId(null);
      setDialogNodeId(configNode.id);
      setContextMenu(null);
    },
    [
      currentGraph,
      effectiveConfig.textModel,
      effectiveConfig.model,
      appendGraph,
      revealCreatedNodes,
      setSelectedNodeIds,
      message,
    ],
  );

  const handleFontSizeChange = useCallback(
    (nodeId: string, fontSize: number) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === nodeId
            ? { ...node, metadata: { ...node.metadata, fontSize } }
            : node,
        ),
      );
    },
    [setNodes],
  );

  const handleUploadRequest = useCallback(
    (node?: CanvasNodeData, position?: Position) => {
      assetInsertPosition.current = position;
      setAssetUploadOpen(false);
      setAssetTarget(node ? { id: node.id, type: node.type } : undefined);
      setSourceFile(undefined);
      setSourceFiles([]);
      setAssetPickerOpen(true);
    },
    [],
  );

  useImperativeHandle(
    documentIntegration?.assetPickerRef,
    (): CanvasAssetPicker =>
      (target, upload = false) => {
        if (integrationRef.current?.frozen) return;
        handleUploadRequest();
        setAssetTarget(target);
        setAssetUploadOpen(upload);
      },
    [handleUploadRequest],
  );

  const uploadLocalAsset = useCallback(() => {
    handleUploadRequest();
    setAssetUploadOpen(true);
  }, [handleUploadRequest]);

  const handleDrop = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (integrationRef.current?.frozen) return;
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    assetInsertPosition.current = undefined;
    setAssetTarget(undefined);
    if (files.length > 1 && files.some((file) => /\.zip$/i.test(file.name))) {
      notifyError(new Error("ZIP导入每次请选择一个压缩包"), "素材尚未导入");
      return;
    }
    setSourceFile(files.length === 1 ? files[0] : undefined);
    setSourceFiles(files.length > 1 ? files : []);
    setAssetPickerOpen(true);
  }, []);

  const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
    if (
      (event.target as HTMLElement).closest(
        "[data-node-id], [data-canvas-no-zoom], input, textarea, [contenteditable=true]",
      )
    )
      return;
    event.preventDefault();
    setNodeCreatePosition(null);
    setContextMenu({ type: "canvas", x: event.clientX, y: event.clientY });
  }, []);

  const handleRetryNode = useCallback(
    async (node: CanvasNodeData) => {
      if (!integrationRef.current?.renderGenerationPanel) return;
      setSelectedNodeIds(new Set([node.id]));
      setDialogNodeId(node.id);
    },
    [setSelectedNodeIds],
  );

  const deleteBatchImage = useCallback(
    (nodeId: string, imageId: string) => {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      if (!node?.metadata?.images?.some((image) => image.id === imageId))
        return;
      if ((node?.metadata?.images?.length || 0) <= 2)
        setExpandedBatchNodeIds(
          (current) => new Set([...current].filter((id) => id !== nodeId)),
        );
      setNodes((prev) =>
        prev.map((item) => {
          if (item.id !== nodeId) return item;
          const images =
            item.metadata?.images?.filter((image) => image.id !== imageId) ||
            [];
          return {
            ...item,
            documentData: item.documentData && {
              ...item.documentData,
              fileReferences: item.documentData.fileReferences?.filter(
                (ref) => ref.referenceKey !== imageId,
              ),
            },
            metadata: {
              ...item.metadata,
              content:
                item.metadata?.primaryImageId === imageId
                  ? images[0]?.content
                  : item.metadata?.content,
              images,
              count: images.length,
              primaryImageId:
                item.metadata?.primaryImageId === imageId
                  ? images[0]?.id
                  : item.metadata?.primaryImageId,
            },
          };
        }),
      );
    },
    [setNodes],
  );

  const retryBatchImage = useCallback(
    (node: CanvasNodeData) => void handleRetryNode(node),
    [handleRetryNode],
  );

  const generateImageFromTextNode = useCallback(
    (node: CanvasNodeData) => {
      if (integrationRef.current) {
        const image = createCanvasNode(
          CanvasNodeType.Image,
          adjacentNodeCenter(
            node,
            getNodeSpec(CanvasNodeType.Image),
            true,
            currentGraph().nodes,
          ),
        );
        try {
          const next = connectCanvasDocument(
            {
              nodes: [...nodesRef.current, image],
              connections: connectionsRef.current,
              backgroundMode,
              showImageInfo,
              viewport: savedViewport,
            },
            node.id,
            image.id,
          );
          if (!applyNodeGraph(next)) return;
          setSelectedNodeIds(new Set([image.id]));
          setSelectedConnectionId(null);
          setDialogNodeId(image.id);
        } catch (error) {
          message.error(
            error instanceof Error ? error.message : "创建图片节点失败",
          );
        }
        return;
      }
      const prompt = (
        node.metadata?.content ||
        node.metadata?.prompt ||
        ""
      ).trim();
      if (!prompt) {
        message.warning("文本节点为空，无法生图");
        return;
      }
      const sourceNode = nodesRef.current.find((item) => item.id === node.id);
      if (!sourceNode) return;
      const nodeSize = getNodeSpec(CanvasNodeType.Config);
      const configNode = createCanvasNode(
        CanvasNodeType.Config,
        adjacentNodeCenter(sourceNode, nodeSize, true, currentGraph().nodes),
        {
          prompt: "",
          model: effectiveConfig.imageModel || effectiveConfig.model,
          size: effectiveConfig.size,
          count: getGenerationCount(
            effectiveConfig.canvasImageCount || effectiveConfig.count,
          ),
        },
      );
      const connection = {
        id: nanoid(),
        fromNodeId: sourceNode.id,
        toNodeId: configNode.id,
      };
      const nextNodes = nodesRef.current
        .map((item) =>
          item.id === sourceNode.id
            ? {
                ...item,
                metadata: {
                  ...item.metadata,
                  content: prompt,
                  prompt,
                  status: NODE_STATUS_SUCCESS,
                },
              }
            : item,
        )
        .concat(configNode);
      const nextConnections = [...connectionsRef.current, connection];
      if (!applyNodeGraph({ nodes: nextNodes, connections: nextConnections }))
        return;
      setSelectedNodeIds(new Set([configNode.id]));
      setSelectedConnectionId(null);
      setDialogNodeId(configNode.id);
    },
    [
      currentGraph,
      effectiveConfig.imageModel,
      effectiveConfig.model,
      effectiveConfig.size,
      effectiveConfig.canvasImageCount,
      effectiveConfig.count,
      applyNodeGraph,
      setSelectedNodeIds,
      backgroundMode,
      showImageInfo,
      savedViewport,
      message,
    ],
  );

  const updateMediaNode = useCallback(
    (updated: CanvasNodeData) => {
      const next = updateCanvasDocumentNode(
        {
          nodes: nodesRef.current,
          connections: connectionsRef.current,
          backgroundMode,
          showImageInfo,
          viewport: savedViewport,
        },
        updated,
      );
      nodesRef.current = next.nodes;
      connectionsRef.current = next.connections;
      setNodes(next.nodes);
      setConnections(next.connections);
    },
    [backgroundMode, showImageInfo, savedViewport, setNodes, setConnections],
  );

  const handleRemoveAsset = useCallback(
    (node: CanvasNodeData) => {
      if (integrationRef.current?.frozen) return;
      updateMediaNode(removeCanvasNodeAsset(node));
      setDialogNodeId(node.id);
    },
    [updateMediaNode],
  );

  const insertAssets = useCallback(
    (assets: readonly InsertAssetPayload[], anchor?: Position) => {
      if (!assets.length) return;
      if (integrationRef.current?.frozen) throw new Error("画布当前不可编辑");
      const added = canvasAssetBatch(
        assets,
        currentGraph().nodes,
        anchor ?? getCanvasCenter(),
        !!anchor,
      );
      if (!setNodes((previous) => [...previous, ...added]))
        throw new Error("画布当前不可编辑");
      setSelectedNodeIds(new Set(added.map((node) => node.id)));
      setSelectedConnectionId(null);
      setDialogNodeId(null);
      if (!anchor) revealCreatedNodes(added);
    },
    [
      currentGraph,
      getCanvasCenter,
      setNodes,
      setSelectedNodeIds,
      revealCreatedNodes,
    ],
  );

  const handleAssetInsert = (assets: readonly InsertAssetPayload[]) => {
    if (integrationRef.current?.frozen) throw new Error("画布当前不可编辑");
    if (assetTarget) {
      if (assets.length !== 1 || assets[0].kind === "subject")
        throw new Error("请选择一个与当前节点类型相同的素材");
      const target = currentGraph().nodes.find(
        (node) => node.id === assetTarget.id,
      );
      if (!target) throw new Error("目标节点已不存在，请关闭素材选择后重试");
      if (assetTarget.insert) assetTarget.insert(assets[0]);
      else updateMediaNode(replaceCanvasNodeAsset(target, assets[0]));
      setSelectedNodeIds(new Set([target.id]));
    } else {
      insertAssets(assets, assetInsertPosition.current);
    }
    restorePickerFocus.current = true;
    setAssetTarget(undefined);
    setAssetPickerOpen(false);
  };

  const [characterStudioOpen, setCharacterStudioOpen] = useState(false);
  const studioTrigger = useRef<HTMLButtonElement>(null);
  const returnToStudioTrigger = useRef(false);
  useLayoutEffect(() => {
    if (characterStudioOpen || !returnToStudioTrigger.current) return;
    returnToStudioTrigger.current = false;
    if (document.activeElement === document.body)
      studioTrigger.current?.focus({ preventScroll: true });
  }, [characterStudioOpen]);
  const suspendStudio = documentIntegration?.suspendCharacterStudio;
  const renderCharacterStudio =
    frozen && !suspendStudio
      ? undefined
      : documentIntegration?.renderCharacterStudio;
  if (characterStudioOpen && !renderCharacterStudio)
    setCharacterStudioOpen(false);
  const openCharacterStudio = useCallback(
    () => setCharacterStudioOpen(true),
    [],
  );
  const takeLibraryCreation = documentIntegration?.takeLibraryCreation;
  const applyLibraryCreation = useCallback(
    (request: LibraryCreation) => {
      if (integrationRef.current?.frozen) return false;
      if (request.character) {
        const projectID = integrationRef.current?.projectId;
        if (!projectID || !request.title || request.type !== "subject")
          return false;
        try {
          const batch = createCanvasCharacter(
            projectID,
            request.title,
            request.character,
            currentGraph().nodes,
            getCanvasCenter(),
            request.entryID,
          );
          if (!appendGraph(batch)) return false;
          revealCreatedNodes(batch.nodes);
          setSelectedNodeIds(new Set([batch.subjectID]));
          setSelectedConnectionId(null);
          setDialogNodeId(null);
          return true;
        } catch (error) {
          notifyError(error, "角色未添加");
          return false;
        }
      }
      if (request.type === "subject" && request.entryID) {
        // One canvas node per library entry, linked by its stable ID even after renaming.
        const id = request.entryID;
        if (!currentGraph().nodes.some((n) => n.id === id)) {
          const capacity = canvasCapacityIssue(
            currentGraph().nodes.length + 1,
            currentGraph().connections.length,
          );
          if (capacity) {
            message.warning(capacity);
            return false;
          }
          const center = getCanvasCenter();
          const base = createCanvasNode("subject", center);
          const subject =
            request.media?.kind === "subject"
              ? request.media.subject
              : undefined;
          const node = setSubjectConfig(
            {
              ...base,
              id,
              title: request.title || base.title,
              serviceData: { ...base.serviceData, id },
            },
            {
              version: 1,
              ...(subject
                ? { subject_id: subject.id, version_id: subject.version_id }
                : {}),
              ...(request.primary
                ? {
                    local: {
                      description: "",
                      references: request.references ?? [],
                      primary: request.primary,
                    },
                  }
                : {}),
            },
            subject ?? request.layout,
          );
          node.position = placeCanvasNode(center, node, currentGraph().nodes);
          if (!setNodes((previous) => [...previous, node])) {
            message.warning("画布当前不可编辑");
            return false;
          }
        }
        const added = currentGraph().nodes.find((node) => node.id === id);
        if (added) revealCreatedNodes([added]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        return true;
      }
      try {
        if (request.mediaBatch?.length) insertAssets(request.mediaBatch);
        else if (request.media) insertAssets([request.media]);
        else createNode(request.type);
        return true;
      } catch (error) {
        notifyError(error, "素材未添加");
        return false;
      }
    },
    [
      currentGraph,
      getCanvasCenter,
      appendGraph,
      revealCreatedNodes,
      setSelectedNodeIds,
      setNodes,
      message,
      insertAssets,
      createNode,
    ],
  );
  useEffect(() => {
    if (!takeLibraryCreation || frozen || !size.width || !size.height) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const request = takeLibraryCreation();
      if (request) applyLibraryCreation(request);
    });
    return () => {
      cancelled = true;
    };
  }, [
    takeLibraryCreation,
    frozen,
    size.width,
    size.height,
    applyLibraryCreation,
  ]);

  // Memoize every callback and render function passed to CanvasNode.
  // CanvasNode uses React.memo, but new prop references would invalidate it on every render and rerender every node
  // during click, hover, or viewport changes, which is especially expensive for Markdown. These useCallback values
  // and their memoized map/handler dependencies remain stable during interaction, so unchanged nodes do not rerender.
  const handleNodeHoverStart = useCallback((nodeId: string) => {
    if (nodeDragRef.current) return;
    setHoveredNodeId(nodeId);
  }, []);
  const handleNodeHoverEnd = useCallback((nodeId: string) => {
    setHoveredNodeId((current) => (current === nodeId ? null : current));
  }, []);
  const handleNodeViewImage = useCallback(
    (node: CanvasNodeData, imageId?: string) => {
      setPreviewNodeId(node.id);
      setPreviewImageId(imageId || null);
    },
    [],
  );
  const handleNodeRetry = useCallback(
    (node: CanvasNodeData) => void handleRetryNode(node),
    [handleRetryNode],
  );
  const handleNodeContextMenu = useCallback(
    (event: ReactMouseEvent, nodeId: string) => {
      event.preventDefault();
      event.stopPropagation();
      setSelectedNodeIds((current) =>
        current.has(nodeId) ? current : new Set([nodeId]),
      );
      setSelectedConnectionId(null);
      setContextMenu({
        type: "node",
        x: event.clientX,
        y: event.clientY,
        nodeId,
      });
    },
    [setSelectedNodeIds],
  );

  const renderNodePanel = useCallback(
    (panelNode: CanvasNodeData) =>
      integrationRef.current?.renderGenerationPanel &&
      ["text", "image", "video", "audio"].includes(panelNode.type) ? (
        integrationRef.current.renderGenerationPanel(
          panelNode.id,
          () => {
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setDialogNodeId(null);
          },
          () => startNodeReferenceSelection(panelNode.id),
        )
      ) : integrationRef.current ? (
        <CanvasDocumentNodePanel
          collaboration={integrationRef.current.textBinding?.(panelNode.id)}
          projectId={documentIntegration?.projectId}
          key={panelNode.id}
          node={panelNode}
          pendingForm={documentIntegration?.pendingForms?.[panelNode.id]}
          onPendingForm={(form) =>
            integrationRef.current?.onPendingForm?.(panelNode.id, form)
          }
          nodes={nodes}
          connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
          mentionReferences={
            mentionReferencesByNodeId.get(panelNode.id) || EMPTY_REFERENCES
          }
          onDisconnectReference={disconnectNodeReference}
          onStartReferenceSelection={startNodeReferenceSelection}
          onChange={(updated) => {
            const next = updateCanvasDocumentNode(
              {
                nodes: nodesRef.current,
                connections: connectionsRef.current,
                backgroundMode,
                showImageInfo,
                viewport: savedViewport,
              },
              updated,
            );
            nodesRef.current = next.nodes;
            connectionsRef.current = next.connections;
            setNodes(next.nodes);
            setConnections(next.connections);
          }}
          onClose={() => setDialogNodeId(null)}
        />
      ) : getNodeDefinition(panelNode.type)?.Panel ? (
        renderPluginPanel(panelNode)
      ) : panelNode.type === CanvasNodeType.Config ? (
        <CanvasConfigComposer
          nodeId={panelNode.id}
          nodes={nodes}
          value={
            panelNode.metadata?.composerContent ??
            panelNode.metadata?.prompt ??
            ""
          }
          inputs={configInputsById.get(panelNode.id) || []}
          connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
          onChange={(composerContent) =>
            handleConfigNodeChange(panelNode.id, { composerContent })
          }
          onClose={() => setDialogNodeId(null)}
          onDisconnectReference={disconnectNodeReference}
          onStartReferenceSelection={startNodeReferenceSelection}
        />
      ) : (
        <CanvasNodePromptPanel
          node={panelNode}
          nodes={nodes}
          mentionReferences={
            mentionReferencesByNodeId.get(panelNode.id) || EMPTY_REFERENCES
          }
          connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
          onPromptChange={handleNodePromptChange}
          onConfigChange={handleConfigNodeChange}
          onClose={() => setDialogNodeId(null)}
          onDisconnectReference={disconnectNodeReference}
          onStartReferenceSelection={startNodeReferenceSelection}
          modeOverride={
            getNodeDefinition(panelNode.type)?.useBuiltinPanel?.mode
          }
          onImageSettingsOpenChange={setNodeImageSettingsOpen}
        />
      ),
    [
      documentIntegration?.projectId,
      documentIntegration?.pendingForms,
      nodes,
      connectedNodesByNodeId,
      mentionReferencesByNodeId,
      disconnectNodeReference,
      startNodeReferenceSelection,
      renderPluginPanel,
      configInputsById,
      handleNodePromptChange,
      handleConfigNodeChange,
      setSelectedNodeIds,
      backgroundMode,
      showImageInfo,
      savedViewport,
      setNodes,
      setConnections,
    ],
  );

  const renderNodeContentPanel = useCallback(
    (contentNode: CanvasNodeData) => {
      const Extension = extensionNodes.getNodeDefinition(
        contentNode.type,
      )?.component;
      if (Extension)
        return (
          <Extension
            editor={sdk.editor}
            shape={toShape(contentNode)}
            isSelected={selectedNodeIds.has(contentNode.id)}
            readOnly={!!documentIntegration?.frozen}
          />
        );
      if (containerKind(contentNode) === "stack")
        return (
          <CanvasStackCard
            members={nodes.filter(
              (node) => node.metadata?.groupId === contentNode.id,
            )}
            onOpen={() => setStackGalleryID(contentNode.id)}
          />
        );
      const tool = documentIntegration?.renderToolNode?.(
        contentNode.id,
        contentNode.type,
        selectedNodeIds.has(contentNode.id),
        nodes,
      );
      if (tool != null)
        return (
          <CanvasMediaSelectionContext.Provider value={selectCanvasMedia}>
            {tool}
          </CanvasMediaSelectionContext.Provider>
        );
      if (contentNode.type !== CanvasNodeType.Config) return null;
      if (documentIntegration) {
        const values = contentNode.documentData?.parameters?.values ?? {};
        return (
          <div className="grid gap-3 p-4">
            <Typeset as="span" variant="label">
              共享生成参数
            </Typeset>
            {Object.keys(values).length ? (
              <dl className="max-h-48 overflow-y-auto text-sm">
                {Object.entries(values).map(([key, value]) => (
                  <div key={key} className="grid grid-cols-2 gap-2 py-1">
                    <dt className="break-all">{key}</dt>
                    <dd className="break-all text-muted-foreground">
                      {JSON.stringify(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <Typeset variant="muted">尚未设置共享参数</Typeset>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDialogNodeId(contentNode.id)}
            >
              编辑共享参数
            </Button>
          </div>
        );
      }
      return (
        <CanvasConfigNodePanel
          node={contentNode}
          inputSummary={getInputSummary(
            configInputsById.get(contentNode.id) || [],
          )}
          onConfigChange={handleConfigNodeChange}
          onComposerToggle={() =>
            setDialogNodeId((current) =>
              current === contentNode.id ? null : contentNode.id,
            )
          }
        />
      );
    },
    [
      nodes,
      sdk.editor,
      extensionNodes,
      documentIntegration,
      selectedNodeIds,
      selectCanvasMedia,
      configInputsById,
      handleConfigNodeChange,
    ],
  );

  const renderStage = (Viewport: typeof InfiniteCanvas) => (
    <section
      data-canvas-workspace
      className="flex h-full min-h-0 flex-1 overflow-hidden"
      style={{ background: theme.canvas.background, color: theme.node.text }}
      onCompositionStartCapture={(event) => {
        composingElement.current = event.target as HTMLElement;
        setComposing(true);
      }}
      onCompositionEndCapture={() => {
        composingElement.current = null;
        setComposing(false);
      }}
      onPointerDownCapture={(event) => {
        const target = event.target;
        // React portal events also reach this owner. Only the canvas can claim a press.
        if (
          !(target instanceof Element) ||
          !event.currentTarget.contains(target)
        )
          return;
        clearPressClick(event.pointerId);
        if (
          !viewportPointerOwner.current &&
          !target.closest("[data-canvas-no-zoom]")
        ) {
          const pressed = pressedCanvasPointers.current;
          if (pressed.size === 0)
            setSelectionBeforePress(selectedNodeIdsRef.current);
          pressed.add(event.pointerId);
        }
      }}
      onClickCapture={onClickCapture}
      onContextMenuCapture={onContextMenuCapture}
      onDoubleClickCapture={onDoubleClickCapture}
    >
      {cinemaCreate && (
        <CinemaKitPicker
          kind={cinemaCreate.kind}
          onClose={() => setCinemaCreate(null)}
          onConfirm={(kit) => {
            const node = makeCinemaNode(
              kit,
              cinemaCreate.position,
              nodesRef.current,
            );
            if (!cinemaCreate.explicit)
              node.position = placeCanvasNode(
                cinemaCreate.position,
                node,
                currentGraph().nodes,
              );
            const next = {
              nodes: [...nodesRef.current, node],
              connections: connectionsRef.current,
            };
            if (!admitGraph(next.nodes, next.connections))
              throw new Error("画布当前不可编辑");
            setNodes(next.nodes);
            if (!cinemaCreate.explicit) revealCreatedNodes([node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
          }}
        />
      )}
      <FeedbackToast
        message={backgroundError ?? ""}
        action={{ label: "重试", onClick: retryBackground }}
      />
      <CanvasSidePanel
        key={assetPanelOwner}
        onPreviewVisibility={showAssetPreview}
        widthLimit={assetLimit}
        referenceNode={assetReferenceNode}
        referencedByIds={referencedByIds}
        onClearReference={() => setAssetReference(null)}
        nodes={nodes}
        names={displayNames}
        selectedNodeIds={selectedNodeIds}
        onFocusNode={focusNode}
        onDownloadSelection={downloadSelection}
        onPreviewNode={setPreviewNodeId}
        referenceAssets={documentIntegration?.renderReferenceAssets?.(0)}
        navigationRef={setAssetNavigationSlot}
      />
      <section
        ref={setViewportLayer}
        data-canvas-text-editing={textEditorId ? true : undefined}
        className="canvas-editor-viewport @container/canvas relative isolate min-w-0 flex-1 overflow-clip"
        onPointerMoveCapture={(event) => {
          // The point held by a pan stays fixed in world coordinates. Avoid
          // forcing layout and sending stale cursor positions between frames.
          if (
            !viewportPointerOwner.current &&
            containerRef.current?.contains(event.target as Node)
          )
            documentIntegration?.onCursor?.(
              screenToCanvas(event.clientX, event.clientY),
            );
        }}
        onPointerLeave={() => documentIntegration?.onCursor?.(null)}
        onFocusCapture={(event) => {
          if (onActivity && event.currentTarget.contains(event.target))
            setFocusedInputNode(canvasInputNode(event.target));
          if (
            panelAnchor &&
            savedPanelNode &&
            panelPortal?.contains(event.target) &&
            event.target.matches('[data-creation-editor="prompt"]') &&
            !event.target.closest("[data-expanded]") &&
            !generatorFitsBelow(size, panelPadding, panelAnchor)
          ) {
            const current = viewportRef.current;
            const next = generatorViewport(
              current,
              size,
              savedPanelNode,
              hasCreationRail,
              isEmptyCanvasMedia(savedPanelNode),
              "edit",
            );
            if (next !== current) visitActivity(next);
          }
        }}
        onBlurCapture={(event) => {
          if (!onActivity || !event.currentTarget.contains(event.target))
            return;
          setFocusedInputNode(
            event.relatedTarget instanceof Element &&
              event.currentTarget.contains(event.relatedTarget)
              ? canvasInputNode(event.relatedTarget)
              : undefined,
          );
        }}
      >
        <CanvasPreviewRenewal.Provider value={renewPreview}>
          <LiveWorkspaceStage
            Viewport={Viewport}
            scene={{
              editor: sceneController,
              nodes,
              connections,
              resized: resizedNode,

              readOnly:
                !!documentIntegration?.frozen &&
                !documentIntegration.openingMove,
              views: new Map(
                visibleNodes.map((node) => {
                  const data = displayNode(node);
                  const content = renderNodeContentPanel(data);
                  return [
                    node.id,
                    <CanvasNode
                      readOnly={documentIntegration?.frozen}
                      isSingleSelection={
                        !deferNodeTools &&
                        selectedNodeIds.size === 1 &&
                        selectedNodeIds.has(node.id)
                      }
                      noteActor={
                        node.type === stickyNoteType
                          ? documentIntegration?.noteActor
                          : undefined
                      }
                      onStickyNoteChange={updateStickyNote}
                      collaboration={
                        node.type === CanvasNodeType.Text ||
                        node.type === stickyNoteType
                          ? documentIntegration?.textBinding?.(node.id)
                          : undefined
                      }
                      key={node.id}
                      data={data}
                      displayName={displayNames.get(node.id)}
                      headingObscured={
                        node.position.y * viewport.k + viewport.y <
                        (size.width <= 480
                          ? 152
                          : size.width >= 768 && isEmptyCanvasMedia(node)
                            ? MEDIA_HEADING_INSET
                            : 88)
                      }
                      scale={viewport.k}
                      isSelected={selectedNodeIds.has(node.id)}
                      isRelated={relatedHighlight.nodeIds.has(node.id)}
                      isFocusRelated={activeNodeId === node.id}
                      isConnectionTarget={
                        connectionTargetNodeId === node.id ||
                        !!tapConnectionTargets?.has(node.id)
                      }
                      isConnecting={Boolean(connectingParams)}
                      referenceSelectionState={
                        !referencePickerNodeId
                          ? undefined
                          : node.id === referencePickerNodeId
                            ? "target"
                            : mediaPick
                              ? isCanvasMediaCandidate(
                                  node,
                                  mediaPick.target,
                                  mediaPick.kinds,
                                )
                                ? "available"
                                : "disabled"
                              : referenceConnectedNodeIds.has(node.id) ||
                                  !isCanvasReferenceNode(node, nodes) ||
                                  (!!documentIntegration &&
                                    !supportsCanvasConnection(
                                      node.type,
                                      nodes.find(
                                        (item) =>
                                          item.id === referencePickerNodeId,
                                      )?.type ?? "",
                                      node,
                                    ))
                                ? "disabled"
                                : "available"
                      }
                      showPanel={
                        !assistantCoversCanvas &&
                        !documentIntegration?.frozen &&
                        !isNodeResizing &&
                        !connectingParams &&
                        dialogNodeId === node.id &&
                        !selectionBox &&
                        !getNodeDefinition(node.type)?.hidePanel &&
                        !isFixedCanvasMedia(node)
                      }
                      isMobile={isMobile}
                      panelBoundary={viewportLayer}
                      panelPortal={panelPortal}
                      registerTextEditor={registerTextEditor}
                      onTextEditExit={
                        documentIntegration?.renderGenerationPanel
                          ? setDialogNodeId
                          : undefined
                      }
                      panelPadding={panelPadding}
                      followNode={
                        panelShift !== undefined && dialogNodeId === node.id
                      }
                      panelSide={
                        dialogNodeId === node.id ? placement.side : undefined
                      }
                      compactPanel={compactPanelID === node.id}
                      editInside={editInside && panelNode?.id === node.id}
                      onPanelOpen={
                        (isMobile || compactPanelID === node.id) &&
                        node.type !== CanvasNodeType.Group &&
                        !documentIntegration?.frozen &&
                        !getNodeDefinition(node.type)?.hidePanel &&
                        !isFixedCanvasMedia(node) &&
                        !hasMultipleSelectedNodes
                          ? setDialogNodeId
                          : undefined
                      }
                      connectionTypes={
                        node.type === stickyNoteType ||
                        (hasMultipleSelectedNodes &&
                          selectedNodeIds.has(node.id))
                          ? NO_HANDLES
                          : documentIntegration
                            ? connectionHandlesFor(node)
                            : undefined
                      }
                      groupChildCount={groupChildCountById.get(node.id) || 0}
                      isGroupDropTarget={dropTargetGroupId === node.id}
                      batchExpanded={expandedBatchNodeIds.has(node.id)}
                      showImageInfo={showImageInfo}
                      mentionReferences={
                        mentionReferencesByNodeId.get(node.id) ||
                        EMPTY_REFERENCES
                      }
                      pluginHost={pluginHost}
                      registryVersion={nodeRegistryVersion}
                      renderPanel={
                        dialogNodeId === node.id ? renderNodePanel : undefined
                      }
                      onPanelClose={closeNodePanel}
                      renderNodeContent={
                        content == null ? undefined : () => content
                      }
                      operationStatus={documentIntegration?.renderOperationStatus?.(
                        data,
                      )}
                      onPreviewLoaded={measureMedia}
                      onDragPointerDown={handleNodePointerDown}
                      onDragMultiClick={handleDragMultiClick}
                      onSelectCapture={handleNodeSelectCapture}
                      onHoverStart={handleNodeHoverStart}
                      onHoverEnd={handleNodeHoverEnd}
                      onConnectStart={handleConnectStart}
                      onResizePointerDown={startNodeResize}
                      onResize={handleNodeResize}
                      onContentChange={handleNodeContentChange}
                      acceptContent={admitNodeContent}
                      onTitleChange={handleNodeTitleChange}
                      getWriteBase={documentIntegration?.getWriteBase}
                      onColorTagChange={changeNodeColorTag}
                      onToggleBatch={toggleBatchExpanded}
                      onSetBatchPrimary={setBatchPrimary}
                      onDuplicateBatchImage={duplicateBatchImage}
                      onDownloadBatchImage={downloadBatchImage}
                      onRetryBatchImage={retryBatchImage}
                      onDeleteBatchImage={deleteBatchImage}
                      onRetry={handleNodeRetry}
                      onViewImage={handleNodeViewImage}
                      onSelectReference={
                        referencePickerNodeId ? selectNodeReference : undefined
                      }
                      onContextMenu={handleNodeContextMenu}
                    />,
                  ] as const;
                }),
              ),
            }}
            containerRef={containerRef}
            minimap={minimap}
            input={{
              onPointerOwnerChange: onViewportPointerOwnerChange,
              hasGraphGesture,
              claimPinch: claimViewportPinch,
              rejectPress: ignorePressClick,
            }}
            onViewportPreview={(next) => {
              if (!viewportPointerOwner.current) takeCamera();
              viewportRef.current = next;
              previewViewport(next);
            }}
            onViewportMotionChange={setViewportMoving}
            tool={canvasTool}
            backgroundMode={backgroundMode}
            onViewportChange={(next) => {
              const camera = sdk.editor.getCamera();
              // A released pointer can repeat the last RAF position. The SDK
              // skips identical cameras, but the layout still has to catch up.
              if (
                !viewportPointerOwner.current &&
                camera.x === next.x &&
                camera.y === next.y &&
                camera.k === next.k
              ) {
                commitCameraWindow(next);
                return;
              }
              sdk.editor.setCamera(next);
            }}
            onBackgroundPointerDown={(event) => {
              if (!referencePickerNodeId) handleBackgroundPointerDown(event);
            }}
            onCanvasDeselect={
              referencePickerNodeId ? undefined : deselectCanvas
            }
            onNodeDoubleClick={(nodeId) => {
              if (referencePickerNodeId) return;
              const node = nodeById.get(nodeId);
              if (!node) return;
              if (["image", "video", "audio", "text"].includes(node.type)) {
                const generator =
                  canFramePanel &&
                  !assistantCoversCanvas &&
                  node.type !== "text" &&
                  !isFixedCanvasMedia(node);
                if (generator) {
                  framedPanel.current = nodeId;
                  setDialogNodeId(nodeId);
                }
                focusNode(nodeId, generator ? "generator" : "body");
                return;
              }
              if (node.type === "director")
                sdk.editor.plugins.run("glowloom.focus", nodeId);
            }}
            onCanvasDoubleClick={(event) => {
              if (referencePickerNodeId || integrationRef.current?.frozen)
                return;
              setContextMenu(null);
              setNodeCreatePosition(
                screenToCanvas(event.clientX, event.clientY),
              );
            }}
            onContextMenu={preventCanvasContextMenu}
            onDrop={handleDrop}
          >
            {documentIntegration?.presenceOverlay && (
              <PresenceLayer
                render={documentIntegration.presenceOverlay}
                size={size}
                nodes={presenceNodes}
                navigate={visitActivity}
              />
            )}
            <svg
              data-canvas-drag-guides
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 z-[60] overflow-visible"
              style={{ color: theme.node.activeStroke, width: 1, height: 1 }}
            />
            <ConnectionFlowProvider>
              <CanvasOverview
                nodes={overview}
                selected={selectedNodeIds}
                onPress={pressOverview}
              />
              <svg
                className="w-reference-panel h-reference-panel absolute top-0 left-0 overflow-visible"
                style={{
                  pointerEvents: "none",
                  transform: "translateZ(0)",
                  zIndex: 0,
                }}
              >
                {showConnections &&
                  visibleConnections.map(({ connection, from, to }) => (
                    <ConnectionPath
                      key={connection.id}
                      connection={connection}
                      from={from}
                      to={to}
                      selected={selectedConnectionId === connection.id}
                      active={relatedHighlight.connectionIds.has(connection.id)}
                      generating={to.metadata?.status === NODE_STATUS_LOADING}
                      onSelect={selectConnection}
                      onContextMenu={openConnectionMenu}
                    />
                  ))}
                <ConnectionFlowLayer
                  containerRef={containerRef}
                  suspended={
                    movingNodes || viewportMoving || selectionBox !== null
                  }
                />
                {pendingConnectionCreate
                  ? (
                      pendingConnectionCreate.sourceNodeIds ?? [
                        pendingConnectionCreate.connection.nodeId,
                      ]
                    ).map((nodeId) => (
                      <ActiveConnectionPath
                        key={nodeId}
                        node={nodeById.get(nodeId)}
                        handle={{
                          ...pendingConnectionCreate.connection,
                          nodeId,
                        }}
                        mouseWorld={pendingConnectionCreate.position}
                        fanout={
                          (pendingConnectionCreate.sourceNodeIds?.length ?? 1) >
                          1
                        }
                      />
                    ))
                  : connectingParams && connectionDragging
                    ? ((connectionTargetNodeId &&
                        connectionTargetAttraction === 1) ||
                      connectionSourceNodeIds.length < 2
                        ? [connectingParams.nodeId]
                        : connectionSourceNodeIds
                      ).map((nodeId) => (
                        <ActiveConnectionPath
                          key={nodeId}
                          node={nodeById.get(nodeId)}
                          handle={{ ...connectingParams, nodeId }}
                          anchorOffset={4 / viewport.k}
                          mouseWorld={mouseWorld}
                          fanout={
                            (!connectionTargetNodeId ||
                              connectionTargetAttraction !== 1) &&
                            connectionSourceNodeIds.length > 1
                          }
                          targetAttraction={connectionTargetAttraction}
                          target={
                            connectionTargetNodeId
                              ? nodeById.get(connectionTargetNodeId)
                              : undefined
                          }
                        />
                      ))
                    : null}
              </svg>
            </ConnectionFlowProvider>

            {selectionBounds ? (
              <svg
                className="pointer-events-none absolute z-[100] overflow-visible"
                style={{
                  left: selectionBounds.left,
                  top: selectionBounds.top,
                  width: selectionBounds.right - selectionBounds.left,
                  height: selectionBounds.bottom - selectionBounds.top,
                }}
              >
                <rect
                  width="100%"
                  height="100%"
                  fill={theme.canvas.selectionFill}
                  stroke={theme.canvas.selectionStroke}
                  strokeOpacity={0.55}
                  strokeWidth={1 / viewport.k}
                  strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`}
                />
              </svg>
            ) : null}
            {pendingConnectionCreate ? (
              <ConnectionCreateMenu
                resolveMedia={documentIntegration?.resolveConnectionMedia}
                previewAudio={documentIntegration?.audioConnections?.preview}
                pending={pendingConnectionCreate}
                existingNode={nodeById.get(
                  pendingConnectionCreate.connection.nodeId,
                )}
                existingNodes={pendingConnectionCreate.sourceNodeIds
                  ?.map((id) => nodeById.get(id))
                  .filter((node): node is CanvasNodeData => !!node)}
                existingType={
                  nodes.find(
                    (node) =>
                      node.id === pendingConnectionCreate.connection.nodeId,
                  )?.type ?? ""
                }
                onCreate={(type) =>
                  createConnectedNode(type, pendingConnectionCreate)
                }
                onClose={cancelPendingConnectionCreate}
              />
            ) : null}
            {nodeCreatePosition ? (
              <NodeCreateMenu
                drama={!!documentIntegration?.createDramaNode}
                position={nodeCreatePosition}
                onCreate={(type) => {
                  const id = createNode(type, nodeCreatePosition);
                  setNodeCreatePosition(null);
                  return id;
                }}
                onClose={() => setNodeCreatePosition(null)}
              />
            ) : null}
          </LiveWorkspaceStage>
        </CanvasPreviewRenewal.Provider>

        {referencePickerNodeId ? (
          <Button
            autoFocus
            data-canvas-no-pan="true"
            variant="outline"
            type="button"
            className="absolute top-4 left-1/2 z-[90] -translate-x-1/2 border px-4 py-2 backdrop-blur"
            onClick={exitNodeReferenceSelection}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                exitNodeReferenceSelection();
              }
            }}
          >
            {mediaPick
              ? "从画布选择媒体 · ESC 取消"
              : "从画布选择参考 · ESC 返回输入框"}
          </Button>
        ) : null}

        {/* Only the open composer can flip the tools. Keep its CSS query
            off the viewport containing all visible cards and connections. */}
        <div className="canvas-node-tools contents">
          <div
            ref={setPanelPortal}
            className="canvas-panel-portal contents"
            inert={movingNodes}
            style={
              {
                visibility: movingNodes ? "hidden" : undefined,
                "--canvas-asset-prompt-height":
                  assetPanelWidth && panelAnchor && panelShift !== undefined
                    ? assetPromptHeight(size, panelAnchor.bottom) + "px"
                    : undefined,
                "--spacing-canvas-composer": assetPanelWidth
                  ? assetPanelWidth + "px"
                  : undefined,
                "--canvas-panel-shift": panelShift
                  ? panelShift + "px"
                  : undefined,
              } as React.CSSProperties
            }
          />
          {toolbarNode?.type === CanvasNodeType.Text &&
          !movingNodes &&
          !isNodeResizing ? (
            <CanvasTextActions
              key={toolbarNode.id}
              node={toolbarNode}
              viewport={viewport}
              canvasSize={size}
              readOnly={documentIntegration?.frozen}
              collaboration={documentIntegration?.textBinding?.(toolbarNode.id)}
              onBackgroundChange={(textBackground) => {
                if (integrationRef.current?.frozen) return;
                handleConfigNodeChange(toolbarNode.id, { textBackground });
              }}
              onContentChange={(content, document) =>
                handleNodeContentChange(toolbarNode.id, content, document)
              }
              acceptContent={(content, richText) =>
                admitGraph(
                  currentGraph().nodes.map((current) =>
                    current.id === toolbarNode.id
                      ? {
                          ...current,
                          metadata: {
                            ...current.metadata,
                            content,
                            richText,
                          },
                        }
                      : current,
                  ),
                  currentGraph().connections,
                )
              }
            />
          ) : null}
          <CanvasNodeHoverToolbar
            canvasSize={size}
            node={
              toolbarNode?.type === CanvasNodeType.Text ||
              toolbarNode?.type === CanvasNodeType.Group ||
              toolbarNode?.type === stickyNoteType ||
              (documentIntegration?.renderToolNode &&
                [
                  "subject",
                  "director",
                  "cinema_studio",
                  "layer_editor",
                  "drama_board",
                  "timeline",
                ].includes(toolbarNode?.type ?? "")) ||
              movingNodes ||
              isNodeResizing ||
              nodeImageSettingsOpen ||
              expandedBatchNodeIds.has(toolbarNode?.id || "")
                ? null
                : toolbarNode
            }
            viewport={viewport}
            extraTools={
              toolbarNode ? buildNodeToolbarItems(toolbarNode) : undefined
            }
            onDeriveProp={documentIntegration?.onDeriveProp}
            assetActions={
              toolbarNode &&
              documentIntegration?.viewStateKey && (
                <>
                  {dramaData(toolbarNode)?.kind !== "character" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={documentIntegration.frozen}
                      onClick={() => toggleSync(toolbarNode.id)}
                    >
                      <Link2 />
                      {toolbarNode.documentData?.parameters?.values?.assetSync
                        ? "解除同步"
                        : "创建同步块"}
                    </Button>
                  )}
                  {documentIntegration.onTransferSelection && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        documentIntegration.onTransferSelection?.(
                          assetSnapshot(toolbarNode),
                        )
                      }
                    >
                      <Forward />
                      发送到其他画布
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => toggleTool(toolbarNode.id)}
                  >
                    {toolbox.includes(toolbarNode.id)
                      ? "从工具箱移除"
                      : "添加到工具箱"}
                  </Button>
                </>
              )
            }
            mediaTools={
              toolbarNode &&
              documentIntegration?.renderMediaTools?.(toolbarNode)
            }
            onInfo={(node) => setInfoNodeId(node.id)}
            onDecreaseFont={(node) =>
              handleFontSizeChange(
                node.id,
                Math.max(10, (node.metadata?.fontSize || 13) - 2),
              )
            }
            onIncreaseFont={(node) =>
              handleFontSizeChange(
                node.id,
                Math.min(32, (node.metadata?.fontSize || 13) + 2),
              )
            }
            onToggleDialog={
              isMobile
                ? undefined
                : (node) =>
                    setDialogNodeId((current) =>
                      current === node.id ? null : node.id,
                    )
            }
            onGenerateImage={generateImageFromTextNode}
            onUpload={handleUploadRequest}
            onRemoveAsset={handleRemoveAsset}
            onDownload={downloadNodeImage}
            onMask={(node) =>
              setImageDerivation({ kind: "mask", nodeId: node.id })
            }
            onCrop={(node) =>
              setImageDerivation({ kind: "crop", nodeId: node.id })
            }
            onSplit={(node) =>
              setImageDerivation({ kind: "split", nodeId: node.id })
            }
            onUpscale={(node) =>
              setImageDerivation({ kind: "upscale", nodeId: node.id })
            }
            onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
            onViewImage={handleNodeViewImage}
            onReversePrompt={createImageReversePromptNodes}
            onRetry={(node) => void handleRetryNode(node)}
            onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
            onDelete={(node) => deleteNodes(new Set([node.id]))}
            onUngroup={(node) => runUngroupCommand(node.id)}
          />
        </div>

        <CanvasStackGallery
          container={stackGallery?.container ?? null}
          members={stackGallery?.members ?? []}
          onClose={() => setStackGalleryID(null)}
        />
        {selectedNodes.length === 1 &&
          containerKind(selectedNodes[0]) &&
          !selectionBox &&
          !movingNodes &&
          !isNodeResizing && (
            <CanvasContainerToolbar
              node={selectedNodes[0]}
              members={nodes.filter(
                (node) => node.metadata?.groupId === selectedNodes[0].id,
              )}
              viewport={viewport}
              readOnly={!!documentIntegration?.frozen}
              onRelease={() => runUngroupCommand(selectedNodes[0].id)}
              onLayout={(mode) => {
                if (integrationRef.current?.frozen) return;
                const container = selectedNodes[0];
                const direct = new Set(
                  nodesRef.current
                    .filter((node) => node.metadata?.groupId === container.id)
                    .map((node) => node.id),
                );
                const arranged = layoutCanvasSelection(
                  nodesRef.current,
                  direct,
                  mode,
                  connectionsRef.current,
                  canvasFrame(size, hasCreationRail),
                );
                const members = arranged.filter((node) => direct.has(node.id));
                if (!members.length) return;
                const rect = getGroupWrapRect(members);
                setNodes(
                  arranged.map((node) =>
                    node.id === container.id
                      ? {
                          ...node,
                          position: { x: rect.x, y: rect.y },
                          width: rect.width,
                          height: rect.height,
                        }
                      : node,
                  ),
                );
              }}
              onBackground={(background) => {
                if (!integrationRef.current?.frozen)
                  setNodes((current) =>
                    current.map((node) =>
                      node.id === selectedNodes[0].id
                        ? setContainerBackground(node, background)
                        : node,
                    ),
                  );
              }}
              onDownload={() =>
                downloadSelection(new Set([selectedNodes[0].id]))
              }
            />
          )}
        {hasMultipleSelectedNodes && !selectionBox ? (
          <CanvasSelectionToolbar
            nodes={selectedNodes}
            viewport={viewport}
            showToolbar={!movingNodes && !isNodeResizing}
            canGroup={canGroupSelection}
            canUngroup={canUngroupSelection}
            onGroup={runGroupCommand}
            onStack={stackSelection}
            onUngroup={() => runUngroupCommand()}
            readOnly={documentIntegration?.frozen}
            onDownload={() => downloadSelection(selectedNodeIdsRef.current)}
            onConnectStart={
              selectedNodes.some(
                (node) => canvasConnectionHandles(node.type).output,
              )
                ? (event) => {
                    const snapshot = snapshotCanvasConnectionSelection(
                      nodesRef.current,
                      selectedNodeIdsRef.current,
                    );
                    if (snapshot)
                      handleConnectStart(
                        event,
                        snapshot.anchorNodeId,
                        "source",
                        snapshot.sourceNodeIds,
                      );
                  }
                : undefined
            }
            onColorTagChange={(tag) =>
              handleColorTagChange(selectedNodeIdsRef.current, tag)
            }
            onLayout={layoutScope === "selection" ? arrangeNodes : undefined}
          />
        ) : null}

        {characterStudioOpen && renderCharacterStudio && (
          <Activity mode={suspendStudio ? "hidden" : "visible"}>
            <CanvasMediaSelectionContext.Provider value={selectCanvasMedia}>
              <CharacterStudioLayer
                render={renderCharacterStudio}
                onCreate={applyLibraryCreation}
                onClose={() => {
                  returnToStudioTrigger.current = true;
                  setCharacterStudioOpen(false);
                }}
              />
            </CanvasMediaSelectionContext.Provider>
          </Activity>
        )}
        <CanvasToolbar
          toolbox={
            toolbox.length
              ? nodes
                  .filter((n) => toolbox.includes(n.id))
                  .map((n) => ({
                    id: n.id,
                    title: n.title,
                    insert: () => insertFragment(assetSnapshot(n), undefined),
                  }))
              : undefined
          }
          drama={!!documentIntegration?.createDramaNode}
          showPluginCommands
          compactCreation={compactCreation}
          bottomDockWidth={
            documentIntegration?.assistantPanelID ? size.width : undefined
          }
          header={(renderMore) =>
            documentIntegration.toolbar({
              nodes,
              renderMore,
              assetNavigationSlot,
              compact: size.width > 0 ? size.width < 768 : undefined,
              onFocusNode: focusNode,
              canUndo: historyState.canUndo,
              canRedo: historyState.canRedo,
              onHome: goHome,
              onProjects: createAndOpenProject,
              onCreateProject: createAndOpenProject,
              onImportImage: () => handleUploadRequest(),
              onUndo: undoCanvas,
              onRedo: redoCanvas,
            })
          }
          viewControls={
            <CanvasZoomControls
              canvasTool={canvasTool}
              onCanvasToolChange={(tool) => sdk.editor.setCurrentTool(tool)}
              scale={viewport.k}
              onScaleChange={setZoomScale}
              onFit={resetViewport}
              onFitSelection={selectedNodeIds.size ? fitSelection : undefined}
              isMiniMapOpen={isMiniMapOpen}
              onToggleMiniMap={toggleMiniMap}
              showConnections={showConnections}
              onToggleConnections={toggleConnections}
              snapToGrid={snapToGrid}
              onToggleSnap={toggleSnap}
            />
          }
          canEdit={!documentIntegration?.frozen}
          selectedCount={selectedNodeIds.size}
          canvasTool={canvasTool}
          canUndo={historyState.canUndo}
          canRedo={historyState.canRedo}
          backgroundMode={backgroundMode}
          showImageInfo={showImageInfo}
          onOpenAssistant={
            documentIntegration?.onOpenAssistant
              ? () =>
                  documentIntegration.onOpenAssistant?.([...selectedNodeIds])
              : undefined
          }
          assistantOpen={documentIntegration?.assistantOpen}
          assistantPanelID={documentIntegration?.assistantPanelID}
          assistantTrigger={documentIntegration?.assistantTrigger}
          onCreateNode={createNode}
          studioTrigger={studioTrigger}
          onOpenCharacterStudio={
            !frozen && renderCharacterStudio ? openCharacterStudio : undefined
          }
          layoutScope={layoutScope}
          onLayout={arrangeNodes}
          onUndo={undoCanvas}
          onRedo={redoCanvas}
          onBrowseAssets={handleUploadRequest}
          onUpload={uploadLocalAsset}
          onDelete={() => deleteNodes(new Set(selectedNodeIds))}
          onClear={() => setClearConfirmOpen(true)}
          onCanvasToolChange={(tool) => sdk.editor.setCurrentTool(tool)}
          onBackgroundModeChange={setBackgroundMode}
          onShowImageInfoChange={setShowImageInfo}
        />

        {contextMenu ? (
          <CanvasNodeContextMenu
            showPluginCommands
            menu={contextMenu}
            onPopulateNode={
              contextMenuNode && isEmptyCanvasMedia(contextMenuNode)
                ? () => handleUploadRequest(contextMenuNode)
                : undefined
            }
            onViewReferences={(nodeId) => {
              setAssetReference({ owner: assetPanelOwner, nodeId });
              setSelectedNodeIds(new Set());
              setSelectedConnectionId(null);
              setDialogNodeId(null);
              setContextMenu(null);
              const panel = useCanvasSidePanelStore.getState();
              panel.setTab("canvas");
              panel.openPanel();
            }}
            onBrowseAssets={() =>
              handleUploadRequest(
                undefined,
                screenToCanvas(contextMenu.x, contextMenu.y),
              )
            }
            onUpload={() => {
              handleUploadRequest(
                undefined,
                screenToCanvas(contextMenu.x, contextMenu.y),
              );
              setAssetUploadOpen(true);
            }}
            canDownload={
              contextDownloadMembers.length > 0 &&
              contextDownloadMembers.every(
                (node) =>
                  node.type === CanvasNodeType.Text || canvasOriginalFile(node),
              )
            }
            onDownload={() => downloadSelection(selectedNodeIdsRef.current)}
            frozen={documentIntegration?.frozen}
            canUndo={historyState.canUndo}
            canRedo={historyState.canRedo}
            onTransfer={
              documentIntegration?.onTransferSelection
                ? () => {
                    const selection = captureSelection();
                    if (selection.nodes.length)
                      documentIntegration.onTransferSelection?.(selection);
                    setContextMenu(null);
                  }
                : undefined
            }
            onCopy={() => {
              if (sdk.editor.plugins.canRun("canvas.copy"))
                sdk.editor.plugins.run("canvas.copy");
              setContextMenu(null);
            }}
            onPaste={() => {
              if (integrationRef.current?.frozen) return;
              if (sdk.editor.plugins.canRun("canvas.paste")) {
                sdk.editor.plugins.run(
                  "canvas.paste",
                  screenToCanvas(contextMenu.x, contextMenu.y),
                );
              } else {
                void pasteSystemClipboard().catch((error) =>
                  notifyError(error, "粘贴失败"),
                );
              }
              setContextMenu(null);
            }}
            onUndo={undoCanvas}
            onRedo={redoCanvas}
            onCreate={(type) => {
              if (integrationRef.current?.frozen) return;
              createNode(type, screenToCanvas(contextMenu.x, contextMenu.y));
              setContextMenu(null);
            }}
            canCaptureVideoFrame={
              contextMenuNode?.type === CanvasNodeType.Video &&
              Boolean(contextMenuNode.metadata?.content)
            }
            canGroup={contextMenu.type === "node" && canGroupSelection}
            canUngroup={contextMenu.type === "node" && canUngroupSelection}
            onClose={() => setContextMenu(null)}
            onEditConnection={
              documentIntegration
                ? () => {
                    if (
                      contextMenu.type !== "connection" ||
                      integrationRef.current?.frozen
                    )
                      return;
                    const edge = connectionsRef.current.find(
                      (item) => item.id === contextMenu.connectionId,
                    )?.documentData;
                    if (edge) setDocumentConnection(edge);
                    setContextMenu(null);
                  }
                : undefined
            }
            onCaptureVideoFrame={(position) => {
              if (contextMenu.type !== "node") return;
              void captureVideoNodeFrame(contextMenu.nodeId, position);
            }}
            onDuplicate={() => {
              if (contextMenu.type !== "node" || integrationRef.current?.frozen)
                return;
              sdk.editor.plugins.run("canvas.duplicate", contextMenu.nodeId);
              setContextMenu(null);
            }}
            onGroup={runGroupCommand}
            onUngroup={() => runUngroupCommand()}
            onDelete={() => {
              if (integrationRef.current?.frozen) return;
              if (contextMenu.type === "node") {
                deleteNodes(
                  new Set(
                    selectedNodeIdsRef.current.has(contextMenu.nodeId)
                      ? selectedNodeIdsRef.current
                      : [contextMenu.nodeId],
                  ),
                );
              } else if (contextMenu.type === "connection") {
                deleteConnection(contextMenu.connectionId);
              }
              setContextMenu(null);
            }}
          />
        ) : null}

        <CanvasNodeInfoModal
          node={infoNode}
          open={Boolean(infoNode)}
          onClose={() => setInfoNodeId(null)}
        />

        {imageDerivation &&
        derivationSource &&
        (documentIntegration?.beginImageDerivation ||
          derivationSource.metadata?.content) ? (
          <CanvasImageDerivation
            key={`${imageDerivation.kind}:${derivationSource.id}`}
            kind={imageDerivation.kind}
            source={derivationSource}
            begin={documentIntegration?.beginImageDerivation}
            readOnly={documentIntegration?.frozen}
            onClose={() => setImageDerivation(null)}
            onApplyLocal={async (images, signal) => {
              const children = await Promise.all(
                images.map(async (node) => {
                  const image = await uploadImage(node.metadata!.content!, {
                    signal,
                  });
                  return {
                    ...node,
                    metadata: { ...node.metadata, ...imageMetadata(image) },
                  };
                }),
              );
              signal.throwIfAborted();
              const current = currentGraph().nodes.find(
                (node) => node.id === derivationSource.id,
              );
              if (
                current?.metadata?.content !==
                derivationSource.metadata?.content
              )
                throw new Error("来源图片已变化，请重新打开图片工具");
              if (
                !applyConnectionGraph(
                  appendCanvasDerivedImages(
                    {
                      nodes: currentGraph().nodes,
                      connections: currentGraph().connections,
                    },
                    derivationSource.id,
                    children,
                  ),
                )
              )
                throw new Error("画布当前无法接收派生图片，请稍后重试");
            }}
            onApplied={(images) => {
              setSelectedNodeIds(new Set(images.map((node) => node.id)));
              if (imageDerivation.kind === "mask") {
                const ref = images[0];
                const target = createCanvasNode(
                  "image",
                  {
                    x: ref.position.x + ref.width + 300,
                    y: ref.position.y + ref.height / 2,
                  },
                  {},
                  nodesRef.current,
                );
                const draft = emptyPromptDraft();
                draft.document.content[0].content = [
                  {
                    type: "text",
                    text: "仅修改参考图中红色标记区域，去掉标记，保持其他区域、构图和光线不变。",
                  },
                ];
                target.serviceData = {
                  id: target.id,
                  node_type: "image",
                  node_action: "generate",
                  config: {
                    draft: { composer: draft as unknown as API.PromptDraft },
                  },
                };
                if (
                  connectDocumentNodes(ref.id, target.id, [
                    ...currentGraph().nodes,
                    target,
                  ])
                ) {
                  setSelectedNodeIds(new Set([target.id]));
                  setDialogNodeId(target.id);
                  revealCreatedNodes([target]);
                }
              } else if (imageDerivation.kind === "split") {
                setSelectedConnectionId(null);
                setDialogNodeId(null);
                message.success(`已切分为 ${images.length} 个子节点`);
              } else {
                setDialogNodeId(images[0].id);
              }
              setImageDerivation(null);
            }}
          />
        ) : null}

        <Dialog
          open={Boolean(superResolveNode?.metadata?.content)}
          onOpenChange={(open) => {
            if (!open) (() => setSuperResolveNodeId(null))();
          }}
        >
          <DialogContent className={"max-h-dialog overflow-y-auto"}>
            <DialogHeader>
              <DialogTitle>{"智能超清"}</DialogTitle>
              <DialogDescription className="sr-only">
                智能超清服务尚未接入。
              </DialogDescription>
            </DialogHeader>
            <div>
              <Typeset
                as="div"
                className="py-8 text-center text-base font-medium"
              >
                {"暂未实现"}
              </Typeset>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(previewContent)}
          onOpenChange={(open) => {
            if (!open) (() => setPreviewNodeId(null))();
          }}
        >
          <DialogContent
            aria-describedby={undefined}
            className="max-h-dialog dialog-canvas overflow-y-auto"
          >
            <DialogHeader>
              <DialogTitle>
                {previewNode?.type === "video" ? "视频详情" : "图片详情"}
              </DialogTitle>
            </DialogHeader>
            <div className="max-h-media-sheet flex items-center justify-center">
              {previewContent && previewNode?.type === "video" ? (
                <video
                  src={previewContent}
                  controls
                  playsInline
                  preload="metadata"
                  aria-label={previewNode.title || "视频预览"}
                  className="max-h-media-sheet max-w-full rounded-xl object-contain"
                />
              ) : previewContent ? (
                <PreviewImage
                  src={previewContent}
                  alt={previewNode?.title || "图片"}
                  className="max-h-media-sheet max-w-full object-contain"
                />
              ) : null}
            </div>
          </DialogContent>
        </Dialog>

        <Dialog
          open={clearConfirmOpen}
          onOpenChange={(open) => {
            if (!open) (() => setClearConfirmOpen(false))();
          }}
        >
          <DialogContent className={"max-h-dialog overflow-y-auto"}>
            <DialogHeader>
              <DialogTitle>{"清空画布？"}</DialogTitle>
              <DialogDescription>
                将移除当前编辑草稿中的所有节点和连线。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              {
                <>
                  <Button
                    onClick={() => setClearConfirmOpen(false)}
                    type={"button"}
                    variant={"secondary"}
                    size="default"
                  >
                    {"取消"}
                  </Button>
                  <Button
                    onClick={clearCanvas}
                    type={"button"}
                    variant={"destructive"}
                    size="default"
                  >
                    {"清空"}
                  </Button>
                </>
              }
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {documentConnection &&
          (() => {
            const source = nodes.find(
              (node) => node.id === documentConnection.fromNodeId,
            );
            const target = nodes.find(
              (node) => node.id === documentConnection.toNodeId,
            );
            return source && target ? (
              <CanvasConnectionDialog
                key={documentConnection.id}
                edge={documentConnection}
                source={source}
                target={target}
                connections={connections.filter(
                  (item) => item.id !== documentConnection.id,
                )}
                onClose={() => setDocumentConnection(null)}
                onConnect={updateDocumentConnection}
              />
            ) : null;
          })()}
        <AssetPickerModal
          projectId={documentIntegration?.projectId}
          getDocumentEpoch={documentIntegration?.getDocumentEpoch}
          open={assetPickerOpen}
          initialUpload={assetUploadOpen}
          kinds={assetTarget ? [assetTarget.type] : undefined}
          confirmLabel={assetTarget?.insert ? "添加素材" : undefined}
          onInsert={handleAssetInsert}
          onCloseAutoFocus={(event) => {
            if (!restorePickerFocus.current) return;
            restorePickerFocus.current = false;
            if (!containerRef.current?.isConnected) return;
            event.preventDefault();
            containerRef.current.focus({ preventScroll: true });
          }}
          onSourceFilesComplete={() => {
            setSourceFiles([]);
            setAssetPickerOpen(false);
          }}
          onClose={() => {
            setAssetPickerOpen(false);
            setAssetTarget(undefined);
            setSourceFile(undefined);
            setSourceFiles([]);
          }}
          sourceFile={sourceFile}
          sourceFiles={sourceFiles}
        />
      </section>
    </section>
  );
  return (
    <Canvas
      editor={sdk.editor}
      plugins={sdk.plugins}
      onMount={documentIntegration?.onEditorMount}
      presence={documentIntegration?.presenceSource}
      components={{ renderStage }}
    />
  );
}
function canvasInputNode(target: Element): string | undefined {
  if (
    !target.closest(
      'textarea, input:is([type="text"], [type="number"], :not([type])), [contenteditable="true"]',
    )
  )
    return;
  return target.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
}
