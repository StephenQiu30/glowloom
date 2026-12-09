"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { CloudOff, Forward } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import dynamic from "next/dynamic";
import { createCanvasAssistantAdoption } from "./assistant/canvas-assistant-adoption";
import { createCanvasDomainConnector } from "./lib/canvas-domain-connection";
import { createCanvasAudioConnector } from "./lib/canvas-audio-connection";
import { previewCanvasAudioConnection } from "@/components/canvas-editor/lib/canvas-audio-connection-preview.ts";
import { useCanvasAudioModelCatalog } from "./hooks/use-canvas-audio-model-catalog";
import { useCanvasAudioSubjectCapabilities } from "./hooks/use-canvas-audio-subject-capabilities";
import { canvasAudioCatalogAcceptsSubjects } from "@/components/canvas-editor/lib/canvas-audio-connection-capability.ts";
import {
  canvasNodeName,
  canvasNodeTypeLabel,
} from "@/components/canvas-editor/search/canvas-node-search-state";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import type { CanvasClipboard } from "@/components/canvas-editor/lib/canvas-clipboard.ts";
import { createCanvasNode } from "@/components/canvas-editor/lib/canvas-node-factory.ts";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
import type { CanvasSelection } from "@/components/conversations/use-conversation";
import { CanvasYjsLiveSession } from "./yjs-live-session";
import { CanvasGenerationPanel } from "@/components/canvas-editor/nodes/canvas-generation-panel.tsx";
import { CanvasOperationStatus } from "@/components/canvas-editor/nodes/canvas-operation-status.tsx";
import { useCanvasOperationTasks } from "./hooks/use-canvas-operation-tasks";
import {
  applyCanvasOperationResult,
  canvasOperationTarget,
} from "./lib/canvas-operation-result";
import type { Task } from "@/components/generation/contracts";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { CanvasPending } from "@/components/canvas-editor/editor/canvas-refresh-shell";
import "@/components/canvas-editor/assistant/assistant.css";
import "./assistant/canvas-conversation.css";
import { ContentState } from "@/components/layout/content-state";
import { CanvasParticipants } from "@/components/canvas-editor/canvas-participants.tsx";
import { SpaceSwitcher, useSpace } from "@/components/spaces/space-context";
import { YjsPresence } from "@/components/canvas-editor/yjs-presence.tsx";
import {
  CanvasConnectionState,
  canvasConnectionMessage,
} from "@/components/canvas-editor/connection-state.tsx";
import { CanvasProviders } from "./editor";
import CanvasPage from "@/components/canvas-editor/editor/canvas-editor.tsx";
import { CanvasTopBar } from "@/components/canvas-editor/controls/canvas-top-bar.tsx";
import { CanvasShareDialog } from "@/components/canvas-editor/controls/canvas-share-dialog";
import { CanvasMediaContext } from "@/components/canvas-editor/lib/canvas-media-context.ts";
import { canvasViewKey } from "@/components/canvas-editor/view-state.ts";
import { isShotVideo } from "./lib/shot-video";
import { canvasSubjectSources } from "./lib/canvas-subject-source";
import { getCSRFToken } from "@/lib/request";
import { useIsMobile } from "@/hooks/use-mobile";
import { useOptionalSession } from "@/components/auth/session";
import { ensureSessionFresh } from "@/components/auth/session-renewal";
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
import {
  isProjectID,
  requireProject,
  type Project,
} from "@/components/projects/project";
import { ProjectCopyDialog } from "@/components/projects/project-copy-dialog";
import { ProjectRenameDialog } from "@/components/projects/project-rename-dialog";
import { useProjectCanvasTitle } from "@/components/projects/project-presentation";
import { ProjectMediaPreview } from "@/components/media/project-media";

const ReferenceLibrary = dynamic(
  () =>
    import("@/components/media/reference-library").then(
      (module) => module.ReferenceLibrary,
    ),
  { loading: () => <ContentState state="loading" title="正在读取参考素材" /> },
);

const CanvasTransferDialog = dynamic(() =>
  import("@/components/canvas-editor/editor/canvas-transfer-dialog.tsx").then(
    (m) => m.CanvasTransferDialog,
  ),
);
const CanvasTransferReceiver = dynamic(() =>
  import("@/components/canvas-editor/editor/canvas-transfer-dialog.tsx").then(
    (m) => m.CanvasTransferReceiver,
  ),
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
const CanvasAssistantPanel = dynamic(
  () =>
    import("@/components/canvas-editor/assistant/canvas-assistant-panel.tsx").then(
      (module) => module.CanvasAssistantPanel,
    ),
  {
    loading: () => (
      <CanvasPending
        className="canvas-assistant-panel justify-center"
        message="正在打开助手…"
      />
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
      <CanvasPending
        className="canvas-conversation-panel canvas-conversation-pending absolute inset-0 z-[60]"
        message="正在打开 AI 对话…"
      />
    ),
  },
);

type ProjectCanvasOptions = {
  takeLibraryCreation?: import("../canvas-editor/types/canvas-document-integration").CanvasDocumentIntegration["takeLibraryCreation"];
  dramaView?: "canvas" | "edit";
  collaborationSlot?: HTMLElement | null;
  onOpenProjectAgent?: (selection?: CanvasSelection) => void;
  projectAssistant?: {
    open: boolean;
    panelID: string;
    trigger: Ref<HTMLButtonElement>;
  };
  onCanvasMentionsChange?: (context: CanvasMentionContext | undefined) => void;
  onBusyChange?: (busy: boolean) => void;
};

export function YjsCanvasWorkspace(
  props: ProjectCanvasOptions & {
    sourceConversationHref?: string;
    initialNodeID?: string;
    initialAgentSession?: string;
    canvasID: string;
    projectID: string;
    actorID: string;
    scopeID: string;
  },
) {
  const [client] = useState(
    () =>
      new CanvasYjsLiveSession({
        ...props,
        csrf: getCSRFToken,
        renew: async (signal) => {
          const session = await ensureSessionFresh(signal, true);
          if (session.actor.id !== props.actorID)
            throw new Error("画布账号已变更");
        },
      }),
  );
  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);
  return (
    <CanvasProviders>
      <CollaborativeEditor client={client} {...props} />
    </CanvasProviders>
  );
}
function CollaborativeEditor({
  client,
  canvasID,
  projectID,
  actorID,
  scopeID,
  initialAgentSession,
  initialNodeID,
  takeLibraryCreation,
  sourceConversationHref,
  dramaView,
  collaborationSlot,
  onOpenProjectAgent,
  projectAssistant,
  onCanvasMentionsChange,
  onBusyChange,
}: ProjectCanvasOptions & {
  sourceConversationHref?: string;
  initialNodeID?: string;
  initialAgentSession?: string;
  client: CanvasYjsLiveSession;
  canvasID: string;
  projectID: string;
  actorID: string;
  scopeID: string;
}) {
  const view = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const session = useOptionalSession();
  const canvasTitle = useProjectCanvasTitle(
    projectID,
    canvasID,
    view.dto?.name,
  );
  const operations = useCanvasOperationTasks({
    projectID,
    canvasID,
    identity: `${actorID}/${scopeID}`,
  });
  const { register: registerTask, complete: completeTask } = operations;
  const operationTargets = useRef(new Map<string, string>());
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
  const adoption = useMemo(
    () => createCanvasAssistantAdoption(client, projectID),
    [client, projectID],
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
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [conversation, setConversation] = useState<
    "unopened" | "open" | "closed"
  >(initialAgentSession || sourceConversationHref ? "open" : "unopened");
  const [conversationWidth, setConversationWidth] = useState(400);
  const conversationTrigger = useRef<HTMLElement | null>(null);
  const [selection, setSelection] =
    useState<
      import("@/components/conversations/use-conversation").CanvasSelection
    >();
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
    setSelection(selected);
    if (document.activeElement instanceof HTMLElement)
      conversationTrigger.current = document.activeElement;
    setLegacyOpen(false);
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
      operationTargets.current.delete(operationID);
      completeTask(nodeID, operationID);
    },
    [client, projectID, canvasID, completeTask],
  );
  const { document: graph, dto } = view;
  const nodesByID = useMemo(
    () => new Map(graph?.nodes.map((node) => [node.id, node])),
    [graph?.nodes],
  );
  const revision = client.contentRevision ?? "";
  const commitSeq = client.commitSeq;
  const synced =
    view.connected && !view.dirty && !view.migration && !view.recovery.length;
  const mentionNodes = useMemo(
    () =>
      graph?.nodes.map((node) => ({
        id: node.id,
        kind: canvasNodeTypeLabel(node.type, node),
        title: canvasNodeName(node),
      })) ?? [],
    [graph?.nodes],
  );
  const canvasMentions = useMemo(
    () => ({ canvasID, revision, commitSeq, synced, nodes: mentionNodes }),
    [canvasID, revision, commitSeq, synced, mentionNodes],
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
  const [timelineID, setTimelineID] = useState(initialNodeID);
  const [sceneFocus, setSceneFocus] = useState<{
    base?: string;
    nodeID?: string;
  }>({});
  const effectiveInitialNodeID =
    sceneFocus.base === initialNodeID
      ? (sceneFocus.nodeID ?? initialNodeID)
      : initialNodeID;
  useEffect(() => {
    onBusyChange?.(view.unsafeToLeave);
    return () => onBusyChange?.(false);
  }, [onBusyChange, view.unsafeToLeave]);
  if (!graph || !dto)
    return (
      <CanvasConnectionState
        message={view.message}
        onRetry={client.retry}
        scopeControl={<SpaceSwitcher compact />}
      />
    );
  if (dramaView === "edit") {
    const timelines = graph.nodes.filter((node) => node.type === "timeline");
    const active =
      timelines.find((node) => node.id === timelineID) ?? timelines[0];
    if (!active)
      return (
        <ContentState
          title="暂无剪辑工程"
          actions={
            view.writable && (
              <Button
                disabled={
                  !view.connected || view.migration || view.unsafeToLeave
                }
                onClick={() => {
                  const { document, connected, writable, migration } =
                    client.getSnapshot();
                  if (
                    !document ||
                    !connected ||
                    !writable ||
                    migration ||
                    document.nodes.some((node) => node.type === "timeline")
                  )
                    return;
                  const node = createCanvasNode(
                    "timeline",
                    { x: 0, y: 0 },
                    undefined,
                    document.nodes,
                  );
                  client.change(
                    { ...document, nodes: [...document.nodes, node] },
                    true,
                  );
                  setTimelineID(node.id);
                }}
              >
                新建剪辑工程
              </Button>
            )
          }
        />
      );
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
      <div className="canvas-workspace flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
          <CanvasTimelineWorkspace
            toolbarHost={collaborationSlot}
            projectSelector={
              timelines.length > 1 && (
                <OptionSelect
                  label="切换剪辑工程"
                  value={active.id}
                  options={timelineOptions}
                  onValueChange={setTimelineID}
                  disabled={view.unsafeToLeave || view.migration}
                />
              )
            }
            client={client}
            projectID={projectID}
            canvasID={canvasID}
            nodeID={active.id}
          />
        </div>
      </div>
    );
  }
  const ordinaryCanvas = dto.kind !== "short_drama";
  const teamInviteID =
    selectedSpace?.id === scopeID &&
    selectedSpace.role === "team_admin" &&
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
      <CanvasParticipants
        client={client}
        actorID={actorID}
        scopeID={scopeID}
        connected={view.connected}
        compact={compact}
        showSelf={false}
        editorCapacity={view.editorCapacity}
        writable={view.writable}
      />
    );
  const conversationOpen = conversation === "open";
  return (
    <CanvasMediaContext.Provider
      value={{
        canvasId: canvasID,
        projectId: projectID,
        scopeId: scopeID,
        bindingRevision: dto.revision!,
      }}
    >
      <div
        className={`canvas-workspace relative ${dramaView ? "h-full" : "h-dvh"}`}
        data-conversation-open={conversationOpen || undefined}
        style={
          {
            "--canvas-conversation-width": `${conversationWidth}px`,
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
              className="flex shrink-0 items-center gap-1"
              aria-label="协作与分享"
            >
              {canvasReadStatus && (
                <span
                  role="status"
                  title={canvasReadStatus}
                  className="shrink-0 text-xs text-muted-foreground"
                >
                  {isMobile ? "只读" : canvasReadStatus}
                </span>
              )}
              {connectionStatus}
              {participantsControl(isMobile)}
              <CanvasShareDialog
                canvasID={canvasID}
                canvasTitle={canvasTitle}
                teamID={teamInviteID}
                path={
                  "/canvas?" +
                  new URLSearchParams({
                    project_id: projectID,
                    canvas_id: canvasID,
                  })
                }
              >
                <Button
                  variant="ghost"
                  size={isMobile ? "icon" : "sm"}
                  className="max-md:size-(--ui-control-size-touch)"
                  aria-label="分享"
                  title="分享"
                >
                  <Forward data-icon="inline-start" />
                  {!isMobile && "分享"}
                </Button>
              </CanvasShareDialog>
            </div>,
            collaborationSlot,
          )}
        <div className="size-full" inert={conversationOpen && isMobile}>
          <CanvasPage
            documentIntegration={{
              projectId: projectID,
              noteActor:
                session?.actor.id === actorID
                  ? { id: actorID, name: session.actor.display_name }
                  : undefined,
              getDocumentEpoch: client.getDocumentEpoch,
              getWriteBase: client.getWriteBase,
              initialState: graph,
              initialNodeID: effectiveInitialNodeID,
              takeLibraryCreation:
                view.connected && view.writable && !view.migration
                  ? takeLibraryCreation
                  : undefined,
              viewStateKey: canvasViewKey(
                actorID,
                scopeID,
                projectID,
                canvasID,
              ),
              mediaContext: {
                canvasId: canvasID,
                projectId: projectID,
                bindingRevision: dto.revision!,
              },
              mediaEnabled: true,
              renderReferenceAssets: (refreshKey) => (
                <ReferenceLibrary embedded refreshKey={refreshKey} />
              ),
              assistantOpen: projectAssistant?.open ?? conversationOpen,
              assistantPanelID: projectAssistant?.panelID,
              assistantTrigger: projectAssistant?.trigger,
              onOpenAssistant: openConversation,
              onTransferSelection: setTransfer,
              canNavigate: !view.unsafeToLeave,
              frozen: !view.writable || view.migration,
              admit: client.canAccept,
              admitConnectionGraph: client.canAcceptConnectionGraph,
              resolveConnectionMedia: client.connectionMediaNode,
              connectDomain: domainConnector.connect,
              beginImageDerivation: client.beginImageDerivation,
              audioConnections,
              onChange: client.change,
              textBinding: client.textBinding,
              renderToolNode: (nodeID, type, selected) =>
                type === "storyboard" ? (
                  <ArchivedStoryboardPreview
                    projectID={projectID}
                    storyboard={
                      nodesByID.get(nodeID)?.serviceData?.config?.storyboard
                    }
                  />
                ) : type === "layer_editor" ? (
                  <CanvasLayerEditor
                    nodeSelected={selected}
                    client={client}
                    nodeID={nodeID}
                    projectID={projectID}
                  />
                ) : type === "timeline" ? (
                  <CanvasTimelineWorkspace
                    client={client}
                    nodeID={nodeID}
                    canvasID={canvasID}
                    projectID={projectID}
                    compact
                  />
                ) : type === "director" ? (
                  <CanvasDirectorWorkspace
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
                    projectID={projectID}
                    client={client}
                    nodeID={nodeID}
                    actorID={actorID}
                    scopeID={scopeID}
                  />
                ) : operations.tasks[nodeID] &&
                  ["text", "image", "video", "audio"].includes(type) ? (
                  <CanvasOperationStatus
                    projectID={projectID}
                    canvasID={canvasID}
                    nodeID={nodeID}
                    operationID={operations.tasks[nodeID]}
                    identity={`${actorID}/${scopeID}`}
                    frozen={!view.writable || view.migration}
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
                    onDismiss={completeTask}
                    onStopped={operations.refresh}
                    onCompleted={completeOperation}
                  />
                ) : null,
              renderGenerationPanel: (nodeID, onSubmitted) => (
                <CanvasGenerationPanel
                  ownerKey={`${actorID}/${scopeID}`}
                  client={client}
                  nodeID={nodeID}
                  canvasID={canvasID}
                  projectID={projectID}
                  onOperationReady={registerOperation}
                  onSubmitted={onSubmitted}
                />
              ),
              onCursor: client.setCursor,
              onActivity: client.setActivity,
              presenceOverlay: (bounds, zoom, renderedNodes) => (
                <YjsPresence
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
                    canvasID={canvasID}
                    projectID={projectID}
                    title={canvasTitle}
                    canDeleteCanvas={false}
                    canRenameCanvas={view.writable && !view.dirty}
                    canSwitchCanvas={!view.unsafeToLeave}
                    renderAccount={
                      ordinaryCanvas
                        ? (compact) => (
                            <WorkspaceAccountControls
                              compact={compact}
                              scopeID={scopeID}
                              canNavigate={!view.unsafeToLeave}
                              onHome={controls.onHome}
                            />
                          )
                        : undefined
                    }
                    teamInviteID={teamInviteID}
                    onDeleteProject={() => {}}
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
                        data-canvas-sync={
                          view.connected
                            ? view.dirty
                              ? "pending"
                              : "synced"
                            : "offline"
                        }
                      >
                        {canvasReadStatus && (
                          <span
                            role="status"
                            title={canvasReadStatus}
                            className="text-xs text-muted-foreground"
                          >
                            <span className="hidden sm:inline">
                              {canvasReadStatus}
                            </span>
                            <span className="sm:hidden">只读</span>
                          </span>
                        )}
                        {connectionStatus}
                        {view.localPersistence === "UNAVAILABLE" &&
                          view.unsafeToLeave && (
                            <span
                              role="status"
                              className="text-xs text-destructive"
                            >
                              本页修改暂未保留
                            </span>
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
                            remainingDrafts={view.recoveryRemaining}
                            writable={
                              view.writable && view.connected && !view.dirty
                            }
                            commitSeq={client.commitSeq}
                            apply={(id, fields, seq) =>
                              client.applyRecovery(id, fields, seq)
                            }
                            discard={client.discardRecovery}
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
            selection={selection}
            canvasMentions={canvasMentions}
            selectedNodeTitle={
              selection?.node_ids.length === 1
                ? nodesByID.get(selection.node_ids[0])?.title
                : undefined
            }
            onClearSelection={() => setSelection(undefined)}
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
            onCanvasSceneApplied={(scene) => {
              if (scene.canvasId === canvasID && scene.focusNodeId) {
                setSceneFocus({
                  base: initialNodeID,
                  nodeID: scene.focusNodeId,
                });
              }
            }}
            onOpenLegacy={() => {
              setConversation("closed");
              setLegacyOpen(true);
            }}
          />
        )}
        {legacyOpen && (
          <CanvasAssistantPanel
            canvasID={canvasID}
            projectID={projectID}
            onClose={() => {
              setLegacyOpen(false);
              if (conversation !== "unopened") setConversation("open");
            }}
            onAdopt={adoption.adoptMedia}
            onAdoptText={adoption.adoptText}
            referenceSources={graph.nodes.flatMap((node) => {
              const assetID = node.documentData?.fileReferences?.find(
                (ref) => ref.purpose === "CONTENT",
              )?.fileId;
              return assetID && ["image", "video", "audio"].includes(node.type)
                ? [
                    {
                      nodeID: node.id,
                      title: node.title,
                      kind: node.type as "image" | "video" | "audio",
                      assetID,
                    },
                  ]
                : [];
            })}
            subjectSources={canvasSubjectSources(graph.nodes, canvasID)}
          />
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

function ArchivedStoryboardPreview({
  projectID,
  storyboard,
}: {
  projectID: string;
  storyboard?: API.Storyboard;
}) {
  const shots = storyboard?.shots ?? [];
  const adopted = shots.find((shot) =>
    isProjectID(shot.adopted?.asset_id),
  )?.adopted;
  return (
    <div className="flex size-full min-h-0 flex-col justify-center gap-2 overflow-hidden p-2">
      {adopted?.asset_id ? (
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-md bg-muted">
          <ProjectMediaPreview
            projectID={projectID}
            id={adopted.asset_id}
            kind="video"
          />
        </div>
      ) : null}
      <span className="text-center text-sm text-muted-foreground">
        历史故事板 · {shots.length} 个镜头
      </span>
    </div>
  );
}
