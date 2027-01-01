import type { ReactNode, Ref, RefObject } from "react";
import type { CanvasActivityControls } from "../lib/canvas-activities";
import type { CanvasEditorState } from "../lib/canvas-document-adapter.ts";
import type { CanvasPendingForms } from "./canvas-recovery.ts";
import type { NodeTextBinding } from "@glowloom/canvas";
import type { CanvasNodeData, ViewportTransform } from "./canvas.ts";

export type BeginCanvasImageDerivation = (
  source: CanvasNodeData,
  signal: AbortSignal,
) => {
  signal: AbortSignal;
  readSource: () => { signal: AbortSignal; bytes: Promise<Blob> };
  submit: (images: CanvasNodeData[]) => Promise<() => Promise<void>>;
};

export type CanvasWriteBaseline = { epoch: string; commitSeq: string };
export type CanvasOperationSlot = (
  heading: HTMLSpanElement | null,
) => ReactNode;
export type CanvasMediaFitChange = {
  index: number;
  before: CanvasNodeData;
  after: CanvasNodeData;
};

export type LibraryCreation = {
  character?: readonly import("../lib/canvas-character-creation").CharacterAsset[];
  references?: import("../subject/subject-node-state").CanvasSubjectMedia[];
  layout?: import("../subject/subject-node-state").SubjectLayout;
  entryID?: string;
  mediaBatch?: readonly import("../../canvas/runtime/components/assets/picker/asset-picker-modal").InsertAssetPayload[];
  type: string;
  title?: string;
  primary?: import("../subject/subject-node-state").CanvasSubjectMedia;
  media?: import("../../canvas/runtime/components/assets/picker/asset-picker-modal").InsertAssetPayload;
};
export type CanvasAssetTarget = Pick<CanvasNodeData, "id" | "type"> & {
  insert?: (asset: NonNullable<LibraryCreation["media"]>) => void;
};
export type CanvasAssetPicker = (
  target: CanvasAssetTarget,
  upload?: boolean,
) => void;
export type CanvasDocumentIntegration = {
  createDramaNode?: (
    type: import("../lib/drama-document").DramaNodeKind,
    position: import("./canvas").Position,
  ) => string | undefined;
  assetPickerRef?: Ref<CanvasAssetPicker>;
  plugins?: readonly import("@glowloom/canvas").CanvasPlugin[];
  onEditorMount?: (
    editor: import("@glowloom/canvas").Editor,
  ) => void | (() => void);
  presenceSource?: import("@glowloom/canvas").CanvasPresence;
  takeLibraryCreation?: () => LibraryCreation | undefined;
  initialNodeID?: string;
  createdNodeIDs?: readonly string[];
  /** Frame existing or created nodes without selecting or opening an editor. */
  frameNodeIDs?: readonly string[];
  focusRequest?: string;
  onManualViewport?: () => void;
  noteActor?: import("../lib/canvas-sticky-note.ts").NoteActor;
  activityControls?: RefObject<CanvasActivityControls | null>;
  presenceOverlay?: (
    bounds: { left: number; top: number; right: number; bottom: number },
    zoom: number,
    nodes: ReadonlyMap<string, CanvasNodeData>,
    navigate: (next: ViewportTransform) => boolean,
  ) => ReactNode;
  onOpenAssistant?: (nodeIDs: string[]) => void;
  /** Local selection only. Presence is remote, throttled and may be truncated. */
  onSelectionChange?: (nodeIDs: string[]) => void;
  assistantOpen?: boolean;
  assistantPanelID?: string;
  assistantTrigger?: Ref<HTMLButtonElement>;
  onTransferSelection?: (
    selection: import("../lib/canvas-clipboard.ts").CanvasClipboard,
  ) => void;
  onActivity?: (
    activity: import("@glowloom/canvas").CanvasActivity | null,
  ) => void;
  onMovePreview?: (
    positions: ReadonlyMap<string, CanvasNodeData["position"]>,
  ) => void;
  onCursor?: (cursor: { x: number; y: number } | null) => void;
  mediaContext?: import("@/components/canvas/lib/canvas-file-preview").CanvasFilePreviewContext;
  mediaEnabled?: boolean;
  mediaFit?: {
    idle: boolean;
    ticket?: number;
    request: (needed: boolean) => number;
    apply?: (changes: readonly CanvasMediaFitChange[]) => boolean;
  };
  renderReferenceAssets?: (refreshKey: number) => ReactNode;
  renderCharacterStudio?: (
    onCreate: (request: LibraryCreation) => boolean,
    onClose: () => void,
  ) => ReactNode;
  textBinding?: (nodeId: string) => NodeTextBinding | undefined;
  onDeriveProp?: (id: string, action: "grid" | "character") => void;
  renderMediaTools?: (node: CanvasNodeData) => ReactNode;
  renderToolNode?: (
    nodeId: string,
    type: string,
    selected: boolean,
    mediaNodes: readonly CanvasNodeData[],
  ) => ReactNode;
  renderOperationStatus?: (node: CanvasNodeData) => CanvasOperationSlot | null;
  renderGenerationPanel?: (
    nodeId: string,
    onSubmitted: () => void,
    onStartReferenceSelection: () => void,
  ) => ReactNode;
  undo?: {
    canUndo: boolean;
    canRedo: boolean;
    undo: () => void;
    redo: () => void;
  };
  viewStateKey?: string;
  projectId?: string;
  getDocumentEpoch?: () => string | null;
  getWriteBase?: () => CanvasWriteBaseline | undefined;
  initialState: CanvasEditorState;
  toolbar: (
    controls: Omit<
      React.ComponentProps<
        typeof import("../controls/canvas-top-bar.tsx").CanvasTopBar
      >,
      "title" | "onRenameProject"
    >,
  ) => ReactNode;
  canNavigate: boolean;
  frozen: boolean;
  /** Keep an existing draft in memory only while renewing the same document. */
  suspendCharacterStudio?: boolean;
  /** Partial, authorized opening view. Only root translations may be queued. */
  opening?: boolean;
  openingMove?: boolean;
  admit?: (state: CanvasEditorState) => boolean;
  admitConnectionGraph?: (state: CanvasEditorState) => boolean;
  resolveConnectionMedia?: (
    node: CanvasEditorState["nodes"][number],
  ) => CanvasEditorState["nodes"][number];
  connectDomain?: (
    request: import("@/components/canvas/lib/canvas-domain-connection").CanvasDomainConnectionRequest,
  ) => Promise<string>;
  beginImageDerivation?: BeginCanvasImageDerivation;
  audioConnections?: {
    prepare?: (sources: CanvasEditorState["nodes"]) => void;
    preview: (
      sources: CanvasEditorState["nodes"],
      target?: CanvasEditorState["nodes"][number],
    ) => import("@/components/generation/prompt-document").PromptDraft;
    connect: (
      request: import("@/components/canvas/lib/canvas-domain-connection").CanvasDomainConnectionRequest & {
        newSources?: CanvasEditorState["nodes"];
      },
    ) => Promise<string>;
  };
  onChange: (
    state: CanvasEditorState,
    stable: boolean,
    resizedNodeIds?: readonly string[],
    writeBase?: CanvasWriteBaseline,
    movedNodeIds?: ReadonlySet<string>,
  ) => void;
  pendingForms?: CanvasPendingForms;
  onPendingForm?: (
    nodeId: string,
    form: CanvasPendingForms[string] | undefined,
  ) => void;
};

/** Recheck the whole connection candidate before a gesture or a visible graph commit. */
export function admitCanvasConnectionGraph(
  integration:
    | Pick<
        CanvasDocumentIntegration,
        "initialState" | "frozen" | "admit" | "admitConnectionGraph"
      >
    | undefined,
  candidate: Pick<CanvasEditorState, "nodes" | "connections">,
): boolean {
  if (!integration) return true;
  if (integration.frozen) return false;
  try {
    const admit = integration.admitConnectionGraph ?? integration.admit;
    return admit?.({ ...integration.initialState, ...candidate }) ?? true;
  } catch {
    return false;
  }
}
