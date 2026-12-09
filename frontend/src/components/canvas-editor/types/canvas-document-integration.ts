import type { ReactNode, Ref } from "react";
import type { CanvasEditorState } from "../lib/canvas-document-adapter.ts";
import type { CanvasGenerationProjection } from "../lib/canvas-generation-projection.ts";
import type { CanvasPendingForms } from "./canvas-recovery.ts";
import type { NodeTextBinding } from "@glowloom/canvas/model";
import type { CanvasNodeData } from "./canvas.ts";

export type BeginCanvasImageDerivation = (
  source: CanvasNodeData,
  signal: AbortSignal,
) => {
  signal: AbortSignal;
  readSource: () => { signal: AbortSignal; bytes: Promise<Blob> };
  submit: (images: CanvasNodeData[]) => Promise<() => Promise<void>>;
};

export type CanvasWriteBaseline = { epoch: string; commitSeq: string };

export type LibraryCreation = {
  entryID?: string;
  mediaBatch?: readonly import("../../canvas/runtime/components/assets/picker/asset-picker-modal").InsertAssetPayload[];
  type: string;
  title?: string;
  primary?: import("../subject/subject-node-state").CanvasSubjectMedia;
  media?: import("../../canvas/runtime/components/assets/picker/asset-picker-modal").InsertAssetPayload;
};
export type CanvasDocumentIntegration = {
  takeLibraryCreation?: () => LibraryCreation | undefined;
  initialNodeID?: string;
  noteActor?: import("../lib/canvas-sticky-note.ts").NoteActor;
  presenceOverlay?: (
    bounds: { left: number; top: number; right: number; bottom: number },
    zoom: number,
    nodes: ReadonlyMap<string, CanvasNodeData>,
  ) => ReactNode;
  onOpenAssistant?: (nodeIDs: string[]) => void;
  assistantOpen?: boolean;
  assistantPanelID?: string;
  assistantTrigger?: Ref<HTMLButtonElement>;
  onTransferSelection?: (
    selection: import("../lib/canvas-clipboard.ts").CanvasClipboard,
  ) => void;
  onActivity?: (
    activity:
      import("@/components/canvas/yjs-live-session").CanvasActivity | null,
  ) => void;
  onCursor?: (cursor: { x: number; y: number } | null) => void;
  mediaContext?: import("@/components/canvas/lib/canvas-file-preview").CanvasFilePreviewContext;
  mediaEnabled?: boolean;
  renderReferenceAssets?: (refreshKey: number) => ReactNode;
  textBinding?: (nodeId: string) => NodeTextBinding | undefined;
  renderToolNode?: (
    nodeId: string,
    type: string,
    selected: boolean,
  ) => ReactNode;
  renderGenerationPanel?: (
    nodeId: string,
    onSubmitted: () => void,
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
      "title" | "onRenameProject" | "onDeleteProject"
    >,
  ) => ReactNode;
  canNavigate: boolean;
  frozen: boolean;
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
  ) => void;
  pendingForms?: CanvasPendingForms;
  onPendingForm?: (
    nodeId: string,
    form: CanvasPendingForms[string] | undefined,
  ) => void;
  generation?: {
    ready?: boolean;
    runs: CanvasGenerationProjection[];
    submitting: string[];
    generate: (nodeId: string) => Promise<void>;
    previewLoaded?: (nodeId: string, source: string) => void;
    recoverPreview?: (nodeId: string, source: string) => void;
    refresh: (
      run: CanvasGenerationProjection,
      retry?: boolean,
    ) => Promise<void>;
  };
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
