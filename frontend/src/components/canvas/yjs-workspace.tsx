"use client";
import { useProductionNodeKinds } from "@/components/projects/use-production-entries";
import { Typeset } from "@/components/ui/typeset";
import { DramaStoryboard } from "./drama-storyboard";
import {
  openingTimeline,
  timelineBoardOrigin,
  type TimelineOrigin,
} from "./drama-production";
import { useDramaWorkspace } from "./drama-workspace";
import { isTeamManager } from "@/components/teams/team-labels";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { CloudOff, Forward, Plus, Search } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import dynamic from "next/dynamic";
import { CanvasDirectorCard } from "@/components/canvas-editor/director/canvas-director-card.tsx";
import { createCanvasDomainConnector } from "./lib/canvas-domain-connection";
import { createCanvasAudioConnector } from "./lib/canvas-audio-connection";
import { previewCanvasAudioConnection } from "@/components/canvas-editor/lib/canvas-audio-connection-preview.ts";
import { useCanvasAudioModelCatalog } from "./hooks/use-canvas-audio-model-catalog";
import { useCanvasAudioSubjectCapabilities } from "./hooks/use-canvas-audio-subject-capabilities";
import { canvasAudioCatalogAcceptsSubjects } from "@/components/canvas-editor/lib/canvas-audio-connection-capability.ts";
import { canvasNodeDirectory } from "./lib/canvas-node-index";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import type { CanvasClipboard } from "@/components/canvas-editor/lib/canvas-clipboard.ts";
import { placeCanvasNode } from "@/components/canvas-editor/lib/canvas-work-area";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
import type { CanvasSelection } from "@/components/conversations/use-conversation";
import {
  CANVAS_MIN_STAGE_WIDTH,
  CONVERSATION_DEFAULT_WIDTH,
  CONVERSATION_INSET,
} from "@/components/canvas-editor/lib/canvas-work-area.ts";
import { createCanvasAssistantAdoption } from "./assistant/canvas-assistant-adoption";
import { useCanvasSceneFocus } from "./hooks/use-canvas-scene-focus";
import { canvasSaveState } from "./lib/canvas-save-state";
import { useSync } from "@glowloom/canvas";
import type { CanvasYjsLiveSession } from "./yjs-live-session";
import {
  createCanvasSession,
  type CanvasSessionScope,
} from "./create-canvas-session";
import {
  CanvasGenerationPanel,
  type CanvasPromptSelection,
} from "@/components/canvas-editor/nodes/canvas-generation-panel.tsx";
import { CanvasOperationStatus } from "@/components/canvas-editor/nodes/canvas-operation-status.tsx";
import { useCanvasOperationTasks } from "./hooks/use-canvas-operation-tasks";
import {
  CanvasApprovalScope,
  CanvasQuoteNode,
  useCanvasQuoteNode,
  useCanvasAdmission,
} from "@/components/conversations/canvas-approval";
import {
  applyCanvasOperationResult,
  canvasOperationTarget,
} from "./lib/canvas-operation-result";
import type { Task } from "@/components/generation/contracts";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { PageLoading } from "@/components/layout/loading-state";
import { CanvasPending } from "@/components/canvas-editor/editor/canvas-refresh-shell";
// The receiver mounts for every workspace. Loading it on the first editable
// render would suspend the whole canvas even when nothing is being transferred.
import {
  CanvasTransferDialog,
  CanvasTransferReceiver,
} from "@/components/canvas-editor/editor/canvas-transfer-dialog.tsx";
import "./assistant/canvas-conversation.css";
import { ContentState } from "@/components/layout/content-state";
import { CanvasParticipants } from "@/components/canvas-editor/canvas-participants.tsx";
import type { CanvasActivityControls } from "@/components/canvas-editor/lib/canvas-activities";
import { SpaceSwitcher, useSpace } from "@/components/spaces/space-context";
import { YjsPresence } from "@/components/canvas-editor/yjs-presence.tsx";
import {
  CanvasConnectionState,
  canvasConnectionMessage,
} from "@/components/canvas-editor/connection-state.tsx";
import { CanvasProviders } from "./editor";
import CanvasPage from "@/components/canvas-editor/editor/canvas-editor.tsx";
import { CanvasNodeSummary } from "@/components/canvas-editor/controls/canvas-node-summary";
import { CanvasNodeSearch } from "@/components/canvas-editor/search/canvas-node-search.tsx";
import { CanvasTopBar } from "@/components/canvas-editor/controls/canvas-top-bar.tsx";
import { CanvasShareDialog } from "@/components/canvas-editor/controls/canvas-share-dialog";
import { CanvasMediaContext } from "@/components/canvas-editor/lib/canvas-media-context.ts";
import { readCanvasView } from "@/components/canvas-editor/lib/canvas-view-state.ts";
import { agentFrameNodeIDs } from "@/components/canvas-editor/lib/canvas-viewport";
import { canvasViewKey } from "@/components/canvas-editor/view-state.ts";
import { isShotVideo } from "./lib/shot-video";
import { useIsMobile } from "@/hooks/use-mobile";
import { useOptionalSession } from "@/components/auth/session";
import { WorkspaceAccountControls } from "@/components/account/workspace-account-controls";
import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";
import { CanvasLocalDrafts } from "@/components/canvas-editor/controls/canvas-local-drafts.tsx";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { getProject } from "@/api/projects";
import { requireProject, type Project } from "@/components/projects/project";
import { ProjectCopyDialog } from "@/components/projects/project-copy-dialog";
import { ProjectRenameDialog } from "@/components/projects/project-rename-dialog";
import { useProjectCanvasTitle } from "@/components/projects/project-presentation";

// Presence and account updates have their own subscriptions. Document
// receipts only need to reach them when access or capacity changes.
const WorkspaceParticipants = memo(CanvasParticipants);
const CanvasAccountControls = memo(WorkspaceAccountControls);

const ReferenceLibrary = dynamic(
  () =>
    import("@/components/media/reference-library").then(
      (module) => module.ReferenceLibrary,
    ),
  { loading: () => <ContentState state="loading" title="正在读取参考素材" /> },
);

const CanvasTimelineWorkspace = dynamic(
  () =>
    import("@/components/canvas-editor/timeline/canvas-timeline-workspace.tsx").then(
      (module) => module.CanvasTimelineWorkspace,
    ),
  {
    loading: () => (
      <CanvasPending className="size-full" message="正在打开时间线…" />
    ),
  },
);
const CanvasLayerEditor = dynamic(
  () =>
    import("@/components/canvas-editor/layers/canvas-layer-editor").then(
      (m) => m.CanvasLayerEditor,
    ),
  {
    loading: () => (
      <CanvasPending className="size-full" message="正在打开图层编辑" />
    ),
  },
);
const CharacterStudio = dynamic(
  () =>
    import("@/components/canvas-editor/subject/character-studio").then(
      (module) => module.CharacterStudio,
    ),
  { loading: () => <CanvasPending message="正在打开角色造型室…" /> },
);
const CanvasSubjectNode = dynamic(
  () =>
    import("@/components/canvas-editor/subject/canvas-subject-node.tsx").then(
      (module) => module.CanvasSubjectNode,
    ),
  {
    loading: () => (
      <CanvasPending className="size-full" message="正在打开主体…" />
    ),
  },
);

const CanvasCinemaKitNode = dynamic(
  () =>
    import("@/components/canvas-editor/cinema-kit/canvas-cinema-kit.tsx").then(
      (m) => m.CanvasCinemaKitNode,
    ),
  {
    loading: () => (
      <CanvasPending className="size-full" message="正在打开导演工具箱" />
    ),
  },
);
const CanvasDirectorWorkspace = dynamic(
  () =>
    import("@/components/canvas-editor/director/canvas-director-workspace.tsx").then(
      (module) => module.CanvasDirectorWorkspace,
    ),
  {
    loading: () => (
      <CanvasPending className="size-full" message="正在打开导演台…" />
    ),
  },
);
const CanvasConversationPanel = dynamic(
  () =>
    import("./assistant/canvas-conversation-panel").then(
      (module) => module.CanvasConversationPanel,
    ),
  {
    loading: () => (
      <PageLoading
        layout="conversation"
        className="canvas-conversation-panel canvas-conversation-pending absolute inset-0 z-[60] p-4"
        message="正在打开 AI 对话…"
      />
    ),
  },
);

export type CanvasWorkspaceExtensions = Pick<
  import("../canvas-editor/types/canvas-document-integration").CanvasDocumentIntegration,
  "plugins" | "onEditorMount"
>;

export type DramaStageContext = {
  client: CanvasYjsLiveSession;
  graph: import("@/components/canvas-editor/lib/canvas-document-adapter").CanvasEditorState;
  dto: API.DocumentDTO;
  writable: boolean;
  saveState: ReturnType<typeof canvasSaveState>;
  editDetails: (id: string) => void;
  director: (id: string, trigger: import("react").ReactElement) => ReactNode;
  renderInput: (id: string) => ReactNode;
  reading: boolean;
  connectImage: ReturnType<typeof useDramaWorkspace>["connectImage"];
};

type ProjectCanvasOptions = CanvasWorkspaceExtensions & {
  takeLibraryCreation?: import("../canvas-editor/types/canvas-document-integration").CanvasDocumentIntegration["takeLibraryCreation"];
  dramaView?: "canvas" | "edit" | "library" | "episodes";
  renderDramaStage?: (context: DramaStageContext) => ReactNode;
  dramaBoardID?: string;
  onTimelineChange?: (id: string, origin?: TimelineOrigin) => void;
  onDramaCanvas?: () => void;
  dramaScript?: ReactNode;
  /** An adopted script supplies the empty canvas action. null defers while loading. */
  shareSlot?: HTMLElement | null;
  dramaCanvasStart?: ReactNode;
  dramaEpisodes?: readonly import("@/components/canvas-editor/lib/drama-document").DramaEpisode[];
  collaborationSlot?: HTMLElement | null;
  onOpenProjectAgent?: (selection?: CanvasSelection) => void;
  projectAssistant?: {
    open: boolean;
    panelID: string;
    trigger: Ref<HTMLButtonElement>;
    focus?: { nodeID: string; request: string; automatic: boolean };
  };
  onCanvasMentionsChange?: (context: CanvasMentionContext | undefined) => void;
  onBusyChange?: (busy: boolean) => void;
};

type WorkspaceProps = ProjectCanvasOptions &
  CanvasSessionScope & {
    sourceConversationHref?: string;
    initialNodeID?: string;
    initialAgentSession?: string;
  };

export function YjsCanvasWorkspace(props: WorkspaceProps) {
  // Each room owns its connection, personal history, editor and plugin scopes.
  const key = canvasViewKey(
    props.actorID,
    props.scopeID,
    props.projectID,
    props.canvasID,
  );
  return (
    <CanvasApprovalScope key={key}>
      <ConnectedWorkspace {...props} viewStateKey={key} />
    </CanvasApprovalScope>
  );
}

// Browsing an empty editing stage is read-only. Reuse the full timeline and
// commit its first edit and node together, with the same IDs the user saw.
function DramaTimeline({
  client,
  canvasID,
  projectID,
  requestedID,
  graph,
  boardID,
  toolbar,
  options,
  onChange,
  onCanvas,
  locked,
  readOnly,
}: {
  client: CanvasYjsLiveSession;
  canvasID: string;
  projectID: string;
  requestedID?: string;
  graph: DramaStageContext["graph"];
  boardID?: string;
  toolbar?: HTMLElement | null;
  options: { value: string; label: string }[];
  onChange?: (id: string) => void;
  onCanvas?: () => void;
  locked: boolean;
  readOnly: boolean;
}) {
  const [opening] = useState(() => ({
    id: requestedID ?? openingTimeline(graph, boardID),
    existing: new Set(options.map((item) => item.value)),
  }));
  const active = requestedID ?? opening.id;
  const [draft] = useState(() => createCanvasNode("timeline", { x: 0, y: 0 }));
  const epoch = client.getDocumentEpoch();
  function insert(value?: API.TimelineConfig) {
    const view = client.getSnapshot();
    const graph = view.document;
    if (
      !graph ||
      readOnly ||
      !view.connected ||
      !view.writable ||
      view.unsafeToLeave ||
      view.migration ||
      !epoch ||
      epoch !== client.getDocumentEpoch() ||
      (!active &&
        graph.nodes.some(
          (n) => n.type === "timeline" && !opening.existing.has(n.id),
        ))
    )
      throw new Error("剪辑工程已更新，请确认后再操作");
    const node = createCanvasNode(
      "timeline",
      { x: 0, y: 0 },
      undefined,
      graph.nodes,
    );
    if (!active) {
      node.id = draft.id;
      node.serviceData = {
        ...node.serviceData,
        id: node.id,
        config: { timeline: value ?? draft.serviceData!.config!.timeline! },
      };
    }
    node.position = placeCanvasNode({ x: 0, y: 0 }, node, graph.nodes);
    const next = { ...graph, nodes: [...graph.nodes, node] };
    if (!client.canAccept(next))
      throw new Error("画布空间不足或仍在同步，请稍后再试");
    client.change(next, true);
    if (!client.getSnapshot().document?.nodes.some((n) => n.id === node.id))
      throw new Error("工程尚未写入，请先检查画布");
    onChange?.(node.id);
  }
  if (active && !options.some((item) => item.value === active))
    return (
      <ContentState
        title="找不到这个剪辑工程"
        actions={
          options.length ? (
            <Button onClick={() => onChange?.(options[0].value)}>
              打开{options[0].label}
            </Button>
          ) : (
            <Button onClick={onCanvas}>回到画布</Button>
          )
        }
      />
    );
  return (
    <CanvasTimelineWorkspace
      toolbarHost={toolbar}
      projectSelector={
        <div className="flex min-w-0 items-center gap-1">
          {options.length > 0 && (
            <OptionSelect
              label="切换剪辑工程"
              value={active ?? ""}
              placeholder="选择剪辑工程"
              options={options}
              className="max-w-44 min-w-0"
              onValueChange={(id) => onChange?.(id)}
              disabled={locked}
            />
          )}
          {!readOnly && (
            <Button
              variant="ghost"
              size="sm"
              title="新建剪辑工程"
              className="@max-3xl/stage:px-1.5"
              disabled={locked}
              onClick={() => {
                try {
                  insert();
                } catch (reason) {
                  toast.error(
                    reason instanceof Error
                      ? reason.message
                      : "无法创建剪辑工程",
                  );
                }
              }}
            >
              <Plus />
              <span className="@max-3xl/stage:sr-only">新建剪辑工程</span>
            </Button>
          )}
        </div>
      }
      client={client}
      projectID={projectID}
      canvasID={canvasID}
      nodeID={active ?? draft.id}
      onDramaCanvas={onCanvas}
      draft={
        active
          ? undefined
          : { value: draft.serviceData!.config!.timeline!, commit: insert }
      }
      initialAssetSource={active ? "imported" : "canvas"}
    />
  );
}

type RoomProps = WorkspaceProps & { viewStateKey: string };

function ConnectedWorkspace(props: RoomProps) {
  const [client] = useState(() =>
    createCanvasSession({
      openingViewport: () => {
        if (props.initialNodeID || props.dramaView || props.takeLibraryCreation)
          return;
        try {
          const record = readCanvasView(
            window.localStorage,
            props.viewStateKey,
          );
          const { x, y, k } = record?.view.viewport ?? { x: 0, y: 0, k: 1 };
          // A spatial hint for this download only. Never part of scene,
          // presence, URLs or stored document data.
          return {
            x: -x / k,
            y: -y / k,
            width: window.innerWidth / k,
            height: window.innerHeight / k,
            saved: !!record,
          };
        } catch {
          return;
        }
      },
      actorID: props.actorID,
      scopeID: props.scopeID,
      projectID: props.projectID,
      canvasID: props.canvasID,
    }),
  );
  return (
    <CanvasProviders>
      <CollaborativeEditor client={client} {...props} />
    </CanvasProviders>
  );
}
function CollaborativeEditor({
  client,
  plugins,
  onEditorMount,
  canvasID,
  projectID,
  actorID,
  scopeID,
  initialAgentSession,
  initialNodeID,
  takeLibraryCreation,
  sourceConversationHref,
  dramaView,
  renderDramaStage,
  dramaBoardID,
  onTimelineChange,
  onDramaCanvas,
  dramaScript,
  shareSlot,
  dramaCanvasStart,
  dramaEpisodes,
  collaborationSlot,
  onOpenProjectAgent,
  projectAssistant,
  onCanvasMentionsChange,
  onBusyChange,
  viewStateKey,
}: RoomProps & { client: CanvasYjsLiveSession }) {
  const view = useSync({ session: client });
  const session = useOptionalSession();
  const canvasTitle = useProjectCanvasTitle(
    projectID,
    canvasID,
    view.dto?.name,
  );
  const admission = useCanvasAdmission(projectID, canvasID);
  // The library shares the document, but it has no active node task UI.
  const operations = useCanvasOperationTasks({
    enabled:
      !!admission ||
      !renderDramaStage ||
      (dramaView !== "library" && dramaView !== "episodes"),
    projectID,
    canvasID,
    admission,
    client,
    identity: `${actorID}/${scopeID}`,
  });
  const { register: registerTask, complete: completeTask } = operations;
  const operationTargets = useRef(new Map<string, string>());
  const activityControls = useRef<CanvasActivityControls>(null);
  const returnSelection = useRef<CanvasPromptSelection | null>(null);
  const locateParticipant = useCallback(
    (clientID: string) => activityControls.current?.locate(clientID),
    [],
  );
  const registerOperation = useCallback(
    (nodeID: string, operationID: string) => {
      if (!operationTargets.current.has(operationID))
        operationTargets.current.set(
          operationID,
          canvasOperationTarget(client, nodeID),
        );
      registerTask(nodeID, operationID);
    },
    [client, registerTask],
  );
  const domainConnector = useMemo(
    () => createCanvasDomainConnector(client, projectID, scopeID),
    [client, projectID, scopeID],
  );
  useEffect(() => {
    domainConnector.start();
    return () => domainConnector.dispose();
  }, [domainConnector]);
  const { catalog: audioCatalog } = useCanvasAudioModelCatalog({
    projectID,
    scopeID,
  });
  const { prepare: prepareAudioSubjects, pinnedSubjects } =
    useCanvasAudioSubjectCapabilities(
      { projectID, scopeID },
      canvasAudioCatalogAcceptsSubjects(audioCatalog, { projectID, scopeID }),
    );
  const audioConnector = useMemo(
    () => createCanvasAudioConnector(client, projectID, scopeID),
    [client, projectID, scopeID],
  );
  useEffect(() => {
    audioConnector.start();
    return () => audioConnector.dispose();
  }, [audioConnector]);
  const audioConnections = useMemo(
    () => ({
      prepare: prepareAudioSubjects,
      preview: (sources: CanvasNodeData[], target?: CanvasNodeData) =>
        previewCanvasAudioConnection(
          audioCatalog,
          { projectID, scopeID },
          sources,
          target,
          pinnedSubjects,
        ),
      connect: audioConnector.connect,
    }),
    [
      audioCatalog,
      audioConnector,
      prepareAudioSubjects,
      pinnedSubjects,
      projectID,
      scopeID,
    ],
  );
  const isMobile = useIsMobile();
  const [conversation, setConversation] = useState<
    "unopened" | "open" | "closed"
  >(() => {
    // On phones the conversation covers the entire canvas. Keep the linked
    // session available, but show the requested shot first.
    if (isMobile && initialNodeID) return "unopened";
    return initialAgentSession || sourceConversationHref ? "open" : "unopened";
  });
  const [conversationWidth, setConversationWidth] = useState(
    CONVERSATION_DEFAULT_WIDTH,
  );
  const conversationTrigger = useRef<HTMLElement | null>(null);
  const [contextIDs, setContextIDs] = useState<string[]>([]);
  const syncSelection = useCallback((ids: string[]) => {
    setContextIDs((current) =>
      current.length === ids.length && current.every((id, i) => id === ids[i])
        ? current
        : ids,
    );
  }, []);
  function openConversation(nodeIDs: string[] = []) {
    const revision = client.contentRevision;
    const selected =
      nodeIDs.length && revision
        ? {
            canvas_id: canvasID,
            revision,
            commit_seq: client.commitSeq,
            node_ids: nodeIDs,
          }
        : undefined;
    if (onOpenProjectAgent) return onOpenProjectAgent(selected);
    syncSelection(nodeIDs);
    if (document.activeElement instanceof HTMLElement)
      conversationTrigger.current = document.activeElement;
    setConversation("open");
  }
  function closeConversation() {
    setConversation("closed");
    requestAnimationFrame(() => conversationTrigger.current?.focus());
  }
  const [transfer, setTransfer] = useState<CanvasClipboard | null>(null);
  const [rename, setRename] = useState<{
    name: string;
    originalName: string;
    base: ReturnType<CanvasYjsLiveSession["getWriteBase"]>;
  } | null>(null);
  const { selected: selectedSpace } = useSpace();
  const canCopyProject =
    view.writable &&
    !view.dirty &&
    selectedSpace?.id === scopeID &&
    selectedSpace.writable;
  const copyTrigger = useRef<HTMLButtonElement | null>(null);
  const [copyProject, setCopyProject] = useState<Project | null>(null);
  const [renameProject, setRenameProject] = useState<Project | null>(null);
  const projectActionRequest = useRef<AbortController | null>(null);
  useEffect(() => () => projectActionRequest.current?.abort(), []);
  const openProjectAction = async (action: "rename" | "copy") => {
    if (
      !view.writable ||
      view.dirty ||
      projectActionRequest.current ||
      (action === "copy" && !canCopyProject)
    )
      return;
    const controller = new AbortController();
    projectActionRequest.current = controller;
    try {
      const project = requireProject(
        await getProject({ pid: projectID }, { signal: controller.signal }),
      );
      if (controller.signal.aborted) return;
      if (project.id !== projectID) throw new Error("画布所属项目不匹配");
      if (action === "copy") {
        if (project.status !== "active" || project.is_delete !== false)
          throw new Error("当前项目无法复制");
        setCopyProject(project);
        return;
      }
      // The main canvas name belongs to the project's lifecycle and revision.
      // Sending it as a Yjs title edit is rejected and seals the local input.
      if (project.canvas_id === canvasID) setRenameProject(project);
      else {
        const name = client.getSnapshot().dto?.name ?? "画布";
        setRename({ name, originalName: name, base: client.getWriteBase() });
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        toast.error(
          cause instanceof Error ? cause.message : "无法读取画布所属项目",
        );
    } finally {
      if (projectActionRequest.current === controller)
        projectActionRequest.current = null;
    }
  };
  useEffect(() => {
    if (!view.unsafeToLeave) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [view.unsafeToLeave]);
  const dismissOperation = useCallback(
    (nodeID: string, operationID: string) => {
      operationTargets.current.delete(operationID);
      completeTask(nodeID, operationID);
    },
    [completeTask],
  );
  const completeOperation = useCallback(
    async (nodeID: string, operationID: string, task: Task) => {
      const outcome = await applyCanvasOperationResult(
        client,
        projectID,
        canvasID,
        nodeID,
        task,
        operationTargets.current.get(operationID),
      );
      if (outcome === "superseded")
        toast.info("节点内容已变化，生成结果已保留在历史中");
      dismissOperation(nodeID, operationID);
    },
    [client, projectID, canvasID, dismissOperation],
  );
  const { document: graph, dto } = view;
  const libraryKinds = useProductionNodeKinds(
    actorID + "/" + scopeID,
    projectID,
    dramaView === "canvas" && !!graph?.nodes.some((n) => n.type === "subject"),
  );
  const bindingRevision = dto?.revision;
  const mediaContext = useMemo(
    () =>
      bindingRevision === undefined
        ? undefined
        : { canvasId: canvasID, projectId: projectID, bindingRevision },
    [canvasID, projectID, bindingRevision],
  );
  // The live document also reports write=false while waiting for an editor seat.
  const previewOnly =
    selectedSpace?.kind === "team" &&
    (selectedSpace.id !== scopeID ||
      !selectedSpace.writable ||
      (!view.editorCapacity?.waiting &&
        !view.migration &&
        (dto?.permissions?.write === false ||
          (view.connected && !view.writable))));
  const scopedMediaContext = useMemo(
    () => mediaContext && { ...mediaContext, scopeId: scopeID, previewOnly },
    [mediaContext, scopeID, previewOnly],
  );
  const nodesByID = useMemo(
    () => canvasNodeDirectory(graph?.nodes ?? []),
    [graph?.nodes],
  );
  const revision = client.contentRevision ?? "";
  const commitSeq = client.commitSeq;
  const saveState = canvasSaveState(view, revision);
  const synced = saveState.state === "synced";
  const canReview =
    synced &&
    view.writable &&
    view.connected &&
    !view.migration &&
    !client.hasPendingCanvasEdit();
  const canvasOffer = useCanvasQuoteNode({
    projectID,
    canvasID,
    revision,
    synced: canReview,
  });
  const { mentions: mentionNodes, readShotDetails } = nodesByID;
  const canvasMentions = useMemo(
    () => ({
      canvasID,
      revision,
      commitSeq,
      synced,
      nodes: mentionNodes,
      readShotDetails,
    }),
    [canvasID, revision, commitSeq, synced, mentionNodes, readShotDetails],
  );
  useEffect(() => {
    onCanvasMentionsChange?.(canvasMentions);
    return () => onCanvasMentionsChange?.(undefined);
  }, [canvasMentions, onCanvasMentionsChange]);
  const [showReconnect, setShowReconnect] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setShowReconnect(!view.connected),
      view.connected ? 0 : 1600,
    );
    return () => window.clearTimeout(timer);
  }, [view.connected]);

  const camera = useCanvasSceneFocus(
    canvasID,
    initialNodeID,
    projectAssistant?.focus,
    !dramaView || dramaView === "canvas",
  );
  const { locate: setSceneFocus, project: agentFocus } = camera;
  const drama = useDramaWorkspace(
    client,
    projectID,
    !!dramaView && dramaView !== "edit",
    !!previewOnly,
    (id) =>
      dramaView === "canvas" &&
      setSceneFocus({
        base: initialNodeID,
        nodeID: id,
        focusRequest: crypto.randomUUID(),
        createdNodeIDs: [id],
      }),
    dramaEpisodes,
  );
  const adoption = useMemo(
    () =>
      createCanvasAssistantAdoption(client, projectID, (nodeID) => {
        setSceneFocus({ base: initialNodeID, nodeID });
        toast.success("结果已保存到画布");
      }),
    [client, projectID, initialNodeID, setSceneFocus],
  );
  const agentFrame = useMemo(() => {
    if (!graph || !agentFocus?.automatic || isMobile) return;
    return agentFrameNodeIDs(graph, agentFocus.nodeID);
  }, [agentFocus, graph, isMobile]);
  useEffect(() => {
    onBusyChange?.(view.unsafeToLeave);
    return () => onBusyChange?.(false);
  }, [onBusyChange, view.unsafeToLeave]);
  if (!graph || !dto)
    return (
      <CanvasConnectionState
        message={view.message}
        preparing={view.preparing || view.connected}
        onRetry={client.retry}
        scopeControl={<SpaceSwitcher compact />}
      />
    );
  const renderDramaInput = (id: string) => (
    <CanvasGenerationPanel
      key={id}
      ownerKey={actorID + "/" + scopeID}
      client={client}
      nodeID={id}
      projectID={projectID}
      canvasID={canvasID}
      onOperationReady={registerOperation}
    />
  );
  const stageSync =
    collaborationSlot &&
    dramaView &&
    dramaView !== "canvas" &&
    createPortal(
      <Typeset
        as="span"
        variant="caption"
        role="status"
        data-canvas-sync={saveState.state}
        className="order-last shrink-0 px-1 whitespace-nowrap @max-5xl/stage:order-none"
      >
        {saveState.label}
      </Typeset>,
      collaborationSlot,
    );
  if (
    (dramaView === "library" || dramaView === "episodes") &&
    renderDramaStage
  ) {
    return (
      <CanvasMediaContext.Provider value={scopedMediaContext}>
        {renderDramaStage({
          client,
          graph,
          dto,
          saveState,
          writable:
            !previewOnly &&
            view.writable &&
            view.connected &&
            !view.migration &&
            !view.openingCount,
          renderInput: renderDramaInput,
          editDetails: drama.editDetails,
          director: (id, trigger) => (
            <CanvasDirectorCard
              Workspace={CanvasDirectorWorkspace}
              client={client}
              projectID={projectID}
              canvasID={canvasID}
              nodeID={id}
              trigger={trigger}
              returnLabel="返回资产库"
            />
          ),
          reading: drama.reading,
          connectImage: drama.connectImage,
        })}
        {drama.dialog}
        {stageSync}
      </CanvasMediaContext.Provider>
    );
  }
  if (dramaView === "edit") {
    const selectTimeline = (id: string) =>
      onTimelineChange?.(
        id,
        timelineBoardOrigin(client.getSnapshot().document ?? graph, id),
      );
    const timelines = graph.nodes.filter((node) => node.type === "timeline");
    const titleCounts = new Map<string, number>();
    const titleOccurrences = new Map<string, number>();
    for (const { title } of timelines)
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    const timelineOptions = timelines.map(({ id, title }) => {
      const occurrence = (titleOccurrences.get(title) ?? 0) + 1;
      titleOccurrences.set(title, occurrence);
      return {
        value: id,
        label:
          (titleCounts.get(title) ?? 0) > 1
            ? `${title}（${occurrence}）`
            : title,
      };
    });
    return (
      <CanvasMediaContext.Provider value={scopedMediaContext}>
        {stageSync}
        <div className="canvas-workspace flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1">
            <DramaTimeline
              client={client}
              canvasID={canvasID}
              projectID={projectID}
              graph={graph}
              boardID={dramaBoardID}
              requestedID={initialNodeID}
              toolbar={collaborationSlot}
              options={timelineOptions}
              onChange={selectTimeline}
              onCanvas={onDramaCanvas}
              locked={view.unsafeToLeave || view.migration}
              readOnly={previewOnly || !view.writable}
            />
          </div>
        </div>
      </CanvasMediaContext.Provider>
    );
  }
  const teamInviteID =
    selectedSpace?.id === scopeID &&
    isTeamManager(selectedSpace.role) &&
    selectedSpace.writable
      ? selectedSpace.team_id || undefined
      : undefined;
  const waitingForSeat = view.connected && view.editorCapacity?.waiting;
  const canvasReadStatus = waitingForSeat
    ? "仅查看 · 编辑席位已满"
    : view.connected &&
        !view.writable &&
        !view.migration &&
        dto.permissions?.write === false
      ? "项目仅限查看"
      : undefined;
  const connectionStatus = !view.connected && showReconnect && (
    <span
      role="status"
      className="flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <CloudOff className="size-4" aria-hidden="true" />
      <span className="max-sm:sr-only">正在重新连接</span>
    </span>
  );
  const participantsControl = (compact: boolean) =>
    view.connected && (
      <WorkspaceParticipants
        client={client}
        actorID={actorID}
        scopeID={scopeID}
        connected={view.connected}
        compact={compact}
        showSelf={false}
        nodes={nodesByID}
        onLocate={locateParticipant}
        editorCapacity={view.editorCapacity}
        writable={view.writable}
      />
    );
  const conversationOpen = conversation === "open";
  return (
    <CanvasMediaContext.Provider value={scopedMediaContext}>
      <div
        className={`canvas-workspace relative ${dramaView ? "h-full" : "h-dvh"}`}
        data-conversation-open={conversationOpen || undefined}
        style={
          {
            "--canvas-conversation-width": `${conversationWidth}px`,
            "--canvas-conversation-inset": `${CONVERSATION_INSET}px`,
            "--canvas-min-stage-width": `${CANVAS_MIN_STAGE_WIDTH}px`,
          } as CSSProperties
        }
      >
        <CanvasTransferReceiver
          client={client}
          canvasID={canvasID}
          projectID={projectID}
          actorID={actorID}
          scopeID={scopeID}
        />
        {transfer && (
          <CanvasTransferDialog
            client={client}
            canvasID={canvasID}
            projectID={projectID}
            actorID={actorID}
            scopeID={scopeID}
            selection={transfer}
            onClose={() => setTransfer(null)}
          />
        )}
        {dramaView === "canvas" &&
          collaborationSlot &&
          createPortal(
            <div
              className="@container/stats flex min-w-0 flex-1 items-center gap-1"
              aria-label="画布统计与搜索"
            >
              {graph && (
                <div className="hidden shrink-0 items-center text-muted-foreground @min-[7rem]/stats:flex">
                  <CanvasNodeSummary
                    nodes={graph.nodes}
                    canvasID={canvasID}
                    projectID={projectID}
                  />
                </div>
              )}
              <div className="@container/disclosure min-w-0 flex-1">
                {graph && (
                  <Typeset
                    as="span"
                    variant="caption"
                    className="hidden border-s ps-2 text-[0.6875rem] whitespace-nowrap @min-[5.25rem]/disclosure:inline"
                  >
                    包含 AI 生成内容
                  </Typeset>
                )}
              </div>
              <CanvasNodeSearch
                dramaProjectID={projectID}
                nodes={graph?.nodes ?? []}
                onLocate={(nodeID) =>
                  setSceneFocus({
                    base: initialNodeID,
                    nodeID,
                    focusRequest: crypto.randomUUID(),
                  })
                }
              >
                <Button
                  variant="ghost"
                  size={isMobile ? "icon" : "icon-sm"}
                  aria-label="搜索画布内容"
                  title="搜索画布内容"
                  disabled={!!view.openingCount}
                >
                  <Search />
                </Button>
              </CanvasNodeSearch>
            </div>,
            collaborationSlot,
          )}
        {dramaView === "canvas" &&
          shareSlot &&
          createPortal(
            <>
              {canvasReadStatus && (
                <Typeset
                  as="span"
                  variant="caption"
                  role="status"
                  title={canvasReadStatus}
                  className="shrink-0"
                >
                  {isMobile ? "只读" : canvasReadStatus}
                </Typeset>
              )}
              {connectionStatus}
              {participantsControl(isMobile)}
              {view.writable && (
                <CanvasShareDialog
                  canvasID={canvasID}
                  canvasTitle={canvasTitle}
                  teamID={teamInviteID}
                >
                  <Button
                    variant="secondary"
                    size={isMobile ? "icon" : "sm"}
                    className="max-md:size-(--ui-control-size-touch)"
                    aria-label="分享"
                    title="分享"
                  >
                    <Forward data-icon="inline-start" />
                    {!isMobile && "分享"}
                  </Button>
                </CanvasShareDialog>
              )}
            </>,
            shareSlot,
          )}
        <div
          className="canvas-editor-host size-full"
          inert={conversationOpen && isMobile}
        >
          {dramaScript ??
            (drama.start &&
            dramaView === "canvas" &&
            dramaCanvasStart !== undefined
              ? dramaCanvasStart
              : drama.start)}
          {drama.dialog}
          <CanvasPage
            documentIntegration={{
              createDramaNode: drama.create,
              assetPickerRef: drama.assetPickerRef,
              plugins,
              onEditorMount,
              onManualViewport:
                conversation !== "unopened" || projectAssistant
                  ? camera.pause
                  : undefined,
              presenceSource: client,
              projectId: projectID,
              noteActor:
                session?.actor.id === actorID
                  ? { id: actorID, name: session.actor.display_name }
                  : undefined,
              getDocumentEpoch: client.getDocumentEpoch,
              getWriteBase: client.getWriteBase,
              initialState: graph,
              initialNodeID: camera.nodeID,
              frameNodeIDs: agentFrame,
              createdNodeIDs: camera.createdNodeIDs,
              takeLibraryCreation:
                !previewOnly &&
                view.connected &&
                view.writable &&
                !view.migration
                  ? takeLibraryCreation
                  : undefined,
              focusRequest: camera.focusRequest,
              viewStateKey,
              mediaContext,
              mediaEnabled: true,
              mediaFit: {
                idle: view.connected && !!view.editorCapacity && synced,
                ticket: view.editorCapacity?.mediaFit,
                request: client.requestMediaFit,
                apply: client.fitMedia,
              },
              renderReferenceAssets: (refreshKey) => (
                <ReferenceLibrary embedded refreshKey={refreshKey} />
              ),
              assistantOpen: projectAssistant?.open ?? conversationOpen,
              assistantPanelID: projectAssistant?.panelID,
              assistantTrigger: projectAssistant?.trigger,
              onOpenAssistant: openConversation,
              onSelectionChange: onOpenProjectAgent ? undefined : syncSelection,
              onTransferSelection: setTransfer,
              canNavigate: !view.unsafeToLeave,
              frozen: previewOnly || !view.writable || view.migration,
              opening: !!view.openingCount,
              openingMove:
                !!view.openingMove &&
                selectedSpace?.id === scopeID &&
                selectedSpace.writable,
              admit: client.canAccept,
              admitConnectionGraph: client.canAcceptConnectionGraph,
              resolveConnectionMedia: client.media.connectionNode,
              connectDomain: domainConnector.connect,
              beginImageDerivation: client.beginImageDerivation,
              audioConnections,
              onChange: client.change,
              textBinding: client.inputs.textBinding,
              suspendCharacterStudio:
                !view.migration &&
                !view.connected &&
                !view.writable &&
                !!client.getDocumentEpoch(),
              renderCharacterStudio: (onCreate, onClose) => (
                <CharacterStudio
                  client={client}
                  projectID={projectID}
                  actorID={actorID}
                  scopeID={scopeID}
                  onCreate={onCreate}
                  onClose={onClose}
                />
              ),
              renderMediaTools: drama.mediaTools,
              onDeriveProp: drama.deriveProp,
              renderToolNode: (nodeID, type, selected, mediaNodes) =>
                type === "drama_board" ? (
                  <DramaStoryboard
                    projectID={projectID}
                    graph={graph}
                    client={client}
                    boardID={nodeID}
                    reading={drama.reading}
                    connectImage={drama.connectImage}
                    mediaNodes={mediaNodes}
                    selected={selected}
                    pickVideo={(id) =>
                      drama.assetPickerRef.current?.({ id, type: "video" })
                    }
                    renderInput={renderDramaInput}
                  />
                ) : type === "image" ? (
                  drama.card(nodesByID.get(nodeID))
                ) : type === "layer_editor" ? (
                  <CanvasLayerEditor
                    nodeSelected={selected}
                    client={client}
                    nodeID={nodeID}
                    projectID={projectID}
                  />
                ) : type === "timeline" ? (
                  <CanvasTimelineWorkspace
                    dramaNode={dramaView === "canvas"}
                    client={client}
                    nodeID={nodeID}
                    canvasID={canvasID}
                    projectID={projectID}
                    compact
                  />
                ) : type === "director" ? (
                  <CanvasDirectorCard
                    Workspace={CanvasDirectorWorkspace}
                    client={client}
                    nodeID={nodeID}
                    canvasID={canvasID}
                    projectID={projectID}
                    compact
                  />
                ) : type === "cinema_studio" ? (
                  <CanvasCinemaKitNode client={client} nodeID={nodeID} />
                ) : type === "subject" ? (
                  <CanvasSubjectNode
                    libraryKind={
                      libraryKinds === null ? null : libraryKinds?.get(nodeID)
                    }
                    projectID={projectID}
                    client={client}
                    nodeID={nodeID}
                    actorID={actorID}
                    scopeID={scopeID}
                  />
                ) : null,
              renderOperationStatus: ({ id: nodeID, type, metadata }) =>
                canvasOffer?.nodeID === nodeID && type === "image"
                  ? () => (
                      <CanvasQuoteNode
                        offer={canvasOffer}
                        revision={revision}
                        synced={canReview}
                      />
                    )
                  : operations.tasks[nodeID] &&
                      ["text", "image", "video", "audio"].includes(type)
                    ? (heading) => (
                        <CanvasOperationStatus
                          heading={heading}
                          projectID={projectID}
                          canvasID={canvasID}
                          nodeID={nodeID}
                          operationID={operations.tasks[nodeID]}
                          overlay={
                            !!(
                              metadata?.content ||
                              metadata?.images?.some(
                                (image) => image.content,
                              ) ||
                              metadata?.texts?.some((text) => text.content)
                            )
                          }
                          identity={`${actorID}/${scopeID}`}
                          client={client}
                          frozen={
                            !view.writable ||
                            !view.connected ||
                            view.migration ||
                            client.hasPendingCanvasEdit()
                          }
                          reviewCandidate={isShotVideo(
                            nodesByID.get(nodeID),
                            dto.kind,
                          )}
                          currentAsset={
                            nodesByID
                              .get(nodeID)
                              ?.documentData?.fileReferences?.find(
                                (ref) => ref.purpose === "CONTENT",
                              )?.fileId
                          }
                          onDismiss={dismissOperation}
                          onStopped={dismissOperation}
                          onCompleted={completeOperation}
                        />
                      )
                    : null,
              renderGenerationPanel: (
                nodeID,
                onSubmitted,
                onStartReferenceSelection,
              ) =>
                canvasOffer?.nodeID === nodeID ||
                (admission?.nodeID === nodeID &&
                  operations.tasks[nodeID] === admission.operationID) ? null : (
                  <CanvasGenerationPanel
                    nodeControls={drama.controls(nodesByID.get(nodeID))}
                    ownerKey={`${actorID}/${scopeID}`}
                    client={client}
                    nodeID={nodeID}
                    canvasID={canvasID}
                    projectID={projectID}
                    onOperationReady={registerOperation}
                    onSubmitted={onSubmitted}
                    onStartReferenceSelection={onStartReferenceSelection}
                    returnSelection={returnSelection}
                  />
                ),
              onCursor: client.setCursor,
              onMovePreview: client.setMovePreview,
              onActivity: client.setActivity,
              activityControls,
              presenceOverlay: (bounds, zoom, renderedNodes, navigate) => (
                <YjsPresence
                  controls={activityControls}
                  tasks={operations.tasks}
                  navigate={navigate}
                  writable={view.writable}
                  client={client}
                  actorID={actorID}
                  scopeID={scopeID}
                  nodes={renderedNodes}
                  bounds={bounds}
                  zoom={zoom}
                />
              ),
              undo: {
                canUndo: view.canUndo,
                canRedo: view.canRedo,
                undo: () => client.history("undo"),
                redo: () => client.history("redo"),
              },
              toolbar: (controls) =>
                dramaView ? null : (
                  <CanvasTopBar
                    {...controls}
                    nodes={view.openingCount ? undefined : controls.nodes}
                    canvasID={canvasID}
                    projectID={projectID}
                    title={canvasTitle}

                    canRenameCanvas={view.writable && !view.dirty}
                    canSwitchCanvas={!view.unsafeToLeave}
                    renderAccount={(compact) => (
                      <CanvasAccountControls
                        notificationInMenu
                        compact={compact}
                        scopeID={scopeID}
                        canNavigate={!view.unsafeToLeave}
                        onHome={controls.onHome}
                      />
                    )}
                    teamInviteID={teamInviteID}
                    canShare={view.writable}

                    onRenameProject={() => void openProjectAction("rename")}
                    onCopyProject={
                      canCopyProject
                        ? (trigger) => {
                            copyTrigger.current = trigger;
                            void openProjectAction("copy");
                          }
                        : undefined
                    }
                    participantsControl={participantsControl}
                    saveControl={
                      <div
                        className="flex items-center gap-2"
                        data-canvas-sync={saveState.state}
                      >
                        {!canvasReadStatus &&
                          !connectionStatus &&
                          !view.recovery.length && (
                            <Typeset
                              as="span"
                              variant="caption"
                              role="status"
                              className="canvas-save-status shrink-0"
                              title={saveState.label}
                            >
                              {saveState.label}
                            </Typeset>
                          )}
                        {canvasReadStatus && (
                          <span
                            role="status"
                            title={canvasReadStatus}
                            className="text-xs text-muted-foreground"
                          >
                            <span className="hidden sm:inline">
                              {canvasReadStatus}
                            </span>
                            <Typeset as="span" className="sm:hidden">
                              只读
                            </Typeset>
                          </span>
                        )}
                        {connectionStatus}
                        {view.localPersistence === "UNAVAILABLE" &&
                          view.unsafeToLeave && (
                            <Typeset
                              as="span"
                              role="status"
                              className="text-xs text-destructive"
                            >
                              本页修改暂未保留
                            </Typeset>
                          )}
                        {view.migration && !view.editorCapacity?.waiting && (
                          <FeedbackToast
                            message="等待具有编辑权限的成员初始化画布"
                            tone="info"
                          />
                        )}
                        {(view.recovery.length > 0 ||
                          view.recoveryRemaining > 0) && (
                          <CanvasLocalDrafts
                            sources={view.recovery}
                            nodeName={(id) => nodesByID.get(id)?.title}
                            remainingDrafts={view.recoveryRemaining}
                            writable={
                              view.writable && view.connected && !view.dirty
                            }
                            commitSeq={client.commitSeq}
                            apply={client.recovery.apply}
                            discard={client.recovery.discard}
                          />
                        )}
                      </div>
                    }
                  />
                ),
            }}
          />
        </div>
        {conversation !== "unopened" && (
          <CanvasConversationPanel
            sourceConversationHref={sourceConversationHref}
            adoption={
              view.writable && view.connected && !view.migration
                ? adoption
                : undefined
            }
            contextIDs={contextIDs}
            canvasMentions={canvasMentions}
            initialSession={initialAgentSession}
            canvasID={canvasID}
            projectID={projectID}
            scopeID={scopeID}
            actorID={actorID}
            writable={view.writable && !view.migration}
            open={conversationOpen}
            width={conversationWidth}
            onWidthChange={setConversationWidth}
            onClose={closeConversation}
            onCanvasSceneApplied={camera.onScene}
          />
        )}
        {conversationOpen && !isMobile && camera.hasLatest && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="absolute top-4 left-1/2 z-40 -translate-x-1/2 rounded-full shadow-sm"
            aria-pressed={!camera.paused}
            onClick={camera.paused ? camera.resume : camera.pause}
          >
            {camera.paused ? "已接管视角 · 回到最新节点" : "跟随助手 · 暂停"}
          </Button>
        )}
        <FeedbackToast
          message={view.message ? canvasConnectionMessage(view.message) : ""}
          action={{ label: "重新连接", onClick: client.retry }}
        />
        <Dialog
          open={rename !== null}
          onOpenChange={(open) => {
            if (!open) setRename(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>重命名画布</DialogTitle>
              <DialogDescription>名称会同步给协作者。</DialogDescription>
            </DialogHeader>
            <Label>
              画布名称
              <Input
                value={rename?.name ?? ""}
                maxLength={128}
                onChange={(event) => {
                  const name = event.target.value;
                  setRename((current) => current && { ...current, name });
                }}
              />
            </Label>
            <DialogFooter>
              <Button
                disabled={
                  !view.writable ||
                  !rename?.name.trim() ||
                  rename.name.trim() === rename.originalName
                }
                onClick={() => {
                  if (!rename) return;
                  try {
                    client.rename(rename.name, rename.base);
                    setRename(null);
                  } catch (error) {
                    toast.error(
                      error instanceof Error ? error.message : "无法修改名称",
                    );
                  }
                }}
              >
                确认名称
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {copyProject && (
          <ProjectCopyDialog
            project={copyProject}
            onCloseAutoFocus={(event) => {
              if (copyTrigger.current?.isConnected) {
                event.preventDefault();
                copyTrigger.current.focus({ preventScroll: true });
              }
            }}
            onClose={() => setCopyProject(null)}
          />
        )}
        {renameProject && (
          <ProjectRenameDialog
            project={renameProject}
            open
            onOpenChange={(open) => {
              if (!open) setRenameProject(null);
            }}
          />
        )}
      </div>
    </CanvasMediaContext.Provider>
  );
}
