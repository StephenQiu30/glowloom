"use client";

import { toast } from "@/components/feedback/notification";
import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { cn } from "cn";
import { Toolbar } from "@/components/ui/toolbar";
import dynamic from "next/dynamic";
import useSWR, { useSWRConfig } from "swr";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { listAgentSkills } from "@/api/agent";
import { ScriptAsset } from "./script-asset";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { DramaRailTools, DramaRailHelp } from "./drama-rail-tools";
import { AssetTree } from "./asset-tree";
import { mountedProjectView } from "./project-view";
import { listCanvases } from "@/api/canvases";
import { readPromptDraft } from "@/api/promptEditor";
import { readStudioBrief } from "./studio-brief";
import { isProjectID } from "@/components/projects/project";
import { getProject } from "@/api/projects";
import {
  getScriptWorkspace,
  listScriptEpisodes,
  listScriptSources,
} from "@/api/script";
import type { RequiredSkillMatcher } from "@/components/conversations/use-conversation";
import { CanvasApprovalScope } from "@/components/conversations/canvas-approval";
import type { ConversationCanvasSceneSync } from "@/components/conversations/conversation-state";
import { useOptionalSession } from "@/components/auth/session";
import { useLoginDialog } from "@/components/layout/basic-layout";
import {
  ArrowRight,
  BookOpen,
  FolderClosed,
  SquarePlay,
  Clapperboard,
  PanelRightOpen,
  LayoutGrid,
  Frame,
} from "lucide-react";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
import { useConversationContext } from "@/components/conversations/conversation-context";
import { DramaWorkspaceLayout } from "./drama-workspace-layout";
import { BookAssetsTask } from "./book-assets-task";
import { assetSkill } from "./book-assets";
import { bookRequestKeys, isBookSession } from "./book-asset-runs";
import { DramaWelcome } from "./drama-welcome";
import { DramaAssistantToolbar } from "./drama-assistant-toolbar";
import { BrandMark } from "@/components/brand/brand";
import { useIsMobile } from "@/hooks/use-mobile";
import styles from "./project-workspace.module.css";
import { ContentState } from "@/components/layout/content-state";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { canvasHref, requireProject } from "@/components/projects/project";
import { useSpace } from "@/components/spaces/space-context";
import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { IconAction } from "@/components/ui/icon-action";
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
} from "@/components/ui/sidebar";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import { RequestError } from "@/lib/request";
import { liveReadRetry } from "@/lib/read-error";
import { ProductionStoryboards } from "./production-storyboards";
import {
  timelineBoardOrigin,
  type TimelineOrigin,
  type ProductionBoard,
} from "@/components/canvas/drama-production";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";
import { EpisodeProduction } from "./episode-production";
import { DramaSettings } from "./drama-settings";
import { ScriptPanel } from "./script-panel";
import {
  linkedEpisodeID,
  type StudioEpisodes,
} from "@/components/conversations/studio-episodes";
import type { ConversationWorkspaceHandle } from "@/components/conversations/conversation-workspace";
import { ScriptWorkflow } from "./script-workflow";
import { ProductionStart } from "./production-start";
import type { AssetKind } from "@/components/projects/project-definitions";
import { useLibraryView } from "./library-view";
import { ProductionAssets } from "./production-assets";
import { VideoPanel } from "./video-panel";
import {
  draftText,
  type SourceSegment,
} from "@/components/conversations/conversation-state";
import {
  persistStudioInput,
  restoreStudioInput,
  consumeStudioInput,
  rememberRedraw,
  type RedrawProgress,
} from "./studio-handoff";
import type {
  CanvasSelection,
  ScriptExcerpt,
} from "@/components/conversations/use-conversation";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import type { SheetIntent } from "./character-turnaround";
import { findCanvasConversation } from "@/components/canvas/assistant/canvas-conversation";
import { scriptResult } from "./script-result";
import {
  createStudioDraft,
  productReference,
  editStudioDraft,
  hasStudioDraft,
  type StudioDraftState,
} from "./studio-draft";
import { CommerceVersion } from "./commerce-version";
import { useBriefs } from "@/components/studios/product";
import { useStudioReferenceCopy } from "./use-studio-reference-copy";
import { CanvasRefreshShell } from "@/components/canvas-editor/editor/canvas-refresh-shell";
import { PageLoading } from "@/components/layout/loading-state";

const ConversationWorkspace = dynamic(
  () =>
    import("@/components/conversations/conversation-workspace").then(
      (m) => m.ConversationWorkspace,
    ),
  {
    loading: () => (
      <PageLoading
        layout="conversation"
        className="p-4"
        message="正在打开短剧 Agent…"
      />
    ),
  },
);

const ProjectCanvas = dynamic(
  () =>
    import("@/components/canvas/yjs-workspace").then(
      (m) => m.YjsCanvasWorkspace,
    ),
  {
    ssr: false,
    loading: () => <CanvasRefreshShell message="正在打开画布" />,
  },
);
const stages = [
  ["script", "剧本", BookOpen],
  ["assets", "制作资产库", FolderClosed],
  ["episodes", "分镜", SquarePlay],
  ["edit", "剪辑", Clapperboard],
] as const;
type Tab = (typeof stages)[number][0] | "create" | "video";

type DramaProjectProps = {
  initialCanvasView?: boolean;
  initialCanvas?: string;
  initialBoard?: string;
  initialClip?: string;
  initialBoardGrid?: boolean;
  initialBrief?: string;
  initialProduct?: string;
  initialNode?: string;
  initialTimeline?: string;
  initialEpisode?: string;
  initialEpisodeDetail?: boolean;
  initialCategory?: string;
  initialExcerpt?: ScriptExcerpt;
  projectID: string;
  initialTab: Tab;
  initialSession?: string;
  initialVideo?: RedrawProgress;
};

export function DramaProject(props: DramaProjectProps) {
  const session = useOptionalSession();
  const space = useSpace();
  const login = useLoginDialog();
  if (!session)
    return (
      <ContentState
        title="登录后打开短剧项目"
        actions={<Button onClick={login}>登录 / 注册</Button>}
      />
    );
  if (space.pending || !space.selected)
    return (
      <ContentState
        state="loading"
        loadingLayout="conversation"
        title="正在核对项目空间"
      />
    );
  const owner = `${session.actor.id}/${space.selected.id}`;
  return (
    <RecoverProject
      key={`${owner}/${props.projectID}/${props.initialBrief ?? ""}`}
      {...props}
      owner={owner}
      actorID={session.actor.id}
      scopeID={space.selected.id}
      writable={space.selected.writable}
    />
  );
}

type ProjectProps = DramaProjectProps & {
  owner: string;
  actorID: string;
  scopeID: string;
  writable: boolean;
};

function RecoverProject(props: ProjectProps) {
  const { owner, projectID, initialBrief, initialSession, initialVideo } =
    props;
  const [local] = useState(() => restoreStudioInput(owner, projectID));
  const recover = initialBrief && !local && !initialSession;
  const result = useSWR(
    recover ? [owner, projectID, initialBrief, "studio-brief"] : null,
    async () => {
      const snapshot = await readPromptDraft({
        pid: projectID,
        id: initialBrief!,
      });
      if (snapshot.draft_id !== initialBrief)
        throw new RequestError("invalid_receipt");
      const input = readStudioBrief(snapshot);
      if (
        input.kind === "redraw" &&
        (initialVideo?.uploadedID || initialVideo?.draftID)
      )
        return { ...input, ...initialVideo, needsFile: false };
      return input;
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const [accepted, setAccepted] = useState(false);
  if (recover && result.error)
    return (
      <ContentState
        state="error"
        title="无法恢复建项输入"
        actions={
          <>
            <Button onClick={() => void result.mutate()}>重新读取</Button>
            <Button asChild variant="outline">
              <Link href={`/short-drama/${projectID}`}>打开原项目</Link>
            </Button>
          </>
        }
      />
    );
  if (recover && !result.data)
    return <ContentState state="loading" title="正在恢复建项输入" />;
  if (recover && result.data?.pins?.length && !accepted)
    return (
      <ContentState
        title="恢复建项参考素材"
        description={`将重新核对 ${result.data.pins.length} 项个人素材的版本与复制权限。`}
        actions={
          <>
            <Button
              onClick={() => {
                persistStudioInput(owner, projectID, result.data!);
                setAccepted(true);
              }}
            >
              核对并继续
            </Button>
            <Button asChild variant="outline">
              <Link href={`/short-drama/${projectID}`}>仅打开项目</Link>
            </Button>
          </>
        }
      />
    );
  return (
    <CanvasApprovalScope>
      <ProjectWorkspace {...props} recovered={local ?? result.data} />
    </CanvasApprovalScope>
  );
}

function ProjectWorkspace(
  props: ProjectProps & { recovered?: ReturnType<typeof restoreStudioInput> },
) {
  // A stage can remount independently of its session boundary on refresh.
  const [activeView] = useState(() =>
    typeof window !== "undefined"
      ? mountedProjectView(props.projectID, window.location)
      : undefined,
  );
  const { owner, projectID } = props;
  const {
    recovered,
    initialBrief,
    initialProduct,
    initialCanvasView,
    initialCanvas,
    initialBoard,
    initialClip,
    initialBoardGrid,
    actorID,
    scopeID,
    initialNode,
    initialTimeline,
    initialEpisode,
    initialEpisodeDetail,
    initialCategory = "all",
    initialExcerpt,
    initialTab,
    initialSession,
    writable,
    initialVideo,
  } = { ...props, ...activeView };
  const { mutate } = useSWRConfig();
  const refreshEpisodeProgress = useCallback(
    (episode: string) => {
      void mutate([owner, projectID, episode, "episode-production"]);
    },
    [mutate, owner, projectID],
  );
  const pendingCreation = useRef<
    | import("@/components/canvas-editor/types/canvas-document-integration").LibraryCreation
    | undefined
  >(undefined);
  const takeLibraryCreation = useCallback(() => {
    const request = pendingCreation.current;
    pendingCreation.current = undefined;
    return request;
  }, []);
  const content = useRef<HTMLDivElement>(null);
  const conversationMemory = useConversationContext();
  const scriptViewport = useRef<HTMLDivElement>(null);
  const [conversationTitle, setConversationTitle] = useState<string>();
  const [autoFocusCanvasNodeID, setAutoFocusCanvasNodeID] = useState<
    string | undefined
  >(undefined);
  const [agentFocus, setAgentFocus] = useState<{
    canvasID: string;
    nodeID: string;
    request: string;
    automatic: boolean;
  }>();
  const isMobile = useIsMobile(1024);
  const [bookOpen, setBookOpen] = useState(false);
  const [bookNavigation, setBookNavigation] = useState(0);
  const [hasBookTask, setHasBookTask] = useState(false);
  const [inspector, setInspector] = useState<HTMLDivElement | null>(null);
  const bookTrigger = useRef<HTMLButtonElement>(null);
  function openBook() {
    setBookNavigation((n) => n + 1);
    setBookOpen(true);
    setAssistantOpen(true);
  }
  const [studioInput, setStudioInput] = useState(recovered);
  // An empty ID keeps the commerce draft blocked until a version is chosen.
  const [product, setProduct] = useState(
    initialProduct ??
      (studioInput?.kind === "create" && studioInput.settings?.commerce
        ? ""
        : undefined),
  );
  const commerce = product !== undefined;
  const briefs = useBriefs(owner, projectID, commerce);
  const selectedProduct = briefs.error
    ? undefined
    : briefs.data?.find((b) => !b.unavailable && b.id === product);
  const briefID = useRef(initialBrief);
  const [chooseSkill, setChooseSkill] = useState(
    studioInput?.kind === "create" && !!studioInput.chooseSkill,
  );
  const videoRefs = useRef<RedrawProgress>(initialVideo ?? {});
  function consume() {
    consumeStudioInput(owner, projectID);
    if (studioInput?.kind === "upload") setStudioInput(undefined);
    briefID.current = undefined;
    const url = new URL(window.location.href);
    url.searchParams.delete("brief");
    url.searchParams.delete("transfer");
    window.history.replaceState(null, "", url);
  }
  function tabURL(next: Tab, keepSession = true) {
    const query = new URLSearchParams({ tab: next });
    if (briefID.current) {
      query.set("brief", briefID.current);
      const transfer = new URLSearchParams(window.location.search).get(
        "transfer",
      );
      if (isProjectID(transfer)) query.set("transfer", transfer);
    }
    if (openedEpisode) query.set("episode", openedEpisode);
    if (next === "episodes" && episodeDetail && !boardID)
      query.set("view", "episode");
    if (next === "assets" && assetCategory !== "all")
      query.set("category", assetCategory);
    if (keepSession && sessionID) query.set("session", sessionID);
    if (keepSession && product) query.set("product", product);
    if (next === "assets" && assetView === "canvas")
      query.set("view", "canvas");
    if (pickedCanvas && pickedCanvas === mainCanvasID)
      query.set("canvas", pickedCanvas);
    if (timelineID)
      query.set(next === "edit" ? "node" : "timeline", timelineID);
    if (boardID) {
      query.set("board", boardID);
      if (next === "episodes" && boardGrid) query.set("view", "grid");
      if (clipID) query.set("clip", clipID);
    }
    if (next === "video") {
      if (videoRefs.current.uploadedID)
        query.set("video_asset", videoRefs.current.uploadedID);
      if (videoRefs.current.draftID)
        query.set("video_draft", videoRefs.current.draftID);
    }
    return `/short-drama/${projectID}?${query}`;
  }
  function recordVideo(progress: RedrawProgress) {
    videoRefs.current = { ...videoRefs.current, ...progress };
    rememberRedraw(owner, projectID, progress);
    if (tab === "video") window.history.replaceState(null, "", tabURL("video"));
  }
  const [tab, setTab] = useState(initialTab);
  const stage = tab === "create" ? "script" : tab === "video" ? "edit" : tab;
  const [assetView, setAssetView] = useState<"canvas" | "list">(
    (initialTab === "assets" && initialNode) || initialCanvasView
      ? "canvas"
      : "list",
  );
  const [previewSource, setPreviewSource] = useState<string>();
  function openScript() {
    setPreviewSource(undefined);
    scriptViewport.current?.scrollTo({ top: 0 });
  }
  const [assistantOverride, setAssistantOpen] = useState<boolean | undefined>(
    initialTab === "create" ? true : undefined,
  );
  const assistantOpen = assistantOverride ?? !isMobile;
  const assistantID = useId();
  const assistantTrigger = useRef<HTMLButtonElement>(null);
  const assistant = useRef<ConversationWorkspaceHandle>(null);
  const [sceneCounts, setSceneCounts] = useState<Map<string, number>>();
  const [promptFocusRequest, requestPromptFocus] = useState(0);
  const [canvasSelection, setCanvasSelection] = useState<CanvasSelection>();
  const [canvasMentions, setCanvasMentions] = useState<CanvasMentionContext>();
  const [collaborationSlot, setCollaborationSlot] =
    useState<HTMLDivElement | null>(null);
  const [shareSlot, setShareSlot] = useState<HTMLDivElement | null>(null);
  const [canvasBusy, setCanvasBusy] = useState(false);
  const [assetCategory, setAssetCategory] = useState(initialCategory);
  const [episodeDetail, setEpisodeDetail] = useState(!!initialEpisodeDetail);
  const [{ readerNavigation, passage }, setReadingTarget] = useState<{
    readerNavigation: number;
    passage?: { id: string; text: string };
  }>({ readerNavigation: 0 });
  function navigateReader(id?: string, text?: string) {
    setReadingTarget(({ readerNavigation }) => ({
      readerNavigation: readerNavigation + 1,
      passage: id && text ? { id, text } : undefined,
    }));
  }
  const [openedEpisode, setOpenedEpisode] = useState(initialEpisode);
  const [sessionID, setSessionID] = useState(initialSession);
  const [segment, setSegment] = useState<SourceSegment>();
  const [linkedSession, setLinkedSession] = useState(initialSession);
  const [method, setMethod] = useState<string | RequiredSkillMatcher>();
  const [methodTitle, setMethodTitle] = useState<string>();
  const [shotCount, setShotCount] = useState("3");
  const [sheet, setSheet] = useState<SheetIntent>();
  const [episodeTask, setEpisodeTask] = useState<{
    episode_id: string;
    continuity: string;
  }>();
  const [excerpt, setExcerpt] = useState<ScriptExcerpt>();
  const [generated, setGenerated] = useState("");
  const [resultText, setResultText] = useState("");
  const result = scriptResult(resultText);
  const [showScriptEditor, setShowScriptEditor] = useState(
    Boolean(initialExcerpt || studioInput?.kind === "upload"),
  );
  const [showDirectory, setShowDirectory] = useState(true);
  const [sourceDirectory, setSourceDirectory] =
    useState<HTMLUListElement | null>(null);
  const [sourceTitle, setSourceTitle] = useState<string>();
  const [scriptActions, setScriptActions] = useState<HTMLDivElement | null>(
    null,
  );
  const [nodeID, setNodeID] = useState(
    initialTab === "assets" ? initialNode : undefined,
  );
  const [timelineID, setTimelineID] = useState(
    initialTab === "edit" ? initialNode : initialTimeline,
  );
  const [boardID, setBoardID] = useState(initialBoard);
  const [clipID, setClipID] = useState(initialClip);
  const [boardGrid, setBoardGrid] = useState(initialBoardGrid ?? false);
  const [newConversation, setNewConversation] = useState(false);
  const [scriptLocked, setScriptLocked] = useState(false);
  const [agentLocked, setAgentLocked] = useState(false);
  const [videoLocked, setVideoLocked] = useState(false);
  const [assetsLocked, setAssetsLocked] = useState(false);
  const [episodeLocked, setEpisodeLocked] = useState(false);
  const locked =
    scriptLocked ||
    agentLocked ||
    videoLocked ||
    assetsLocked ||
    episodeLocked ||
    canvasBusy;
  async function readCurrentProject() {
    const detail = await getProject({ pid: projectID });
    const value = requireProject(detail, true);
    if (value.id !== projectID || value.is_delete || value.status === "copying")
      throw new RequestError("invalid_receipt");
    return { ...value, description: detail.description };
  }
  const project = useSWR(
    [owner, projectID, "short-drama-project"],
    readCurrentProject,
  );
  const [pickedCanvas, pickCanvas] = useState(initialCanvas);
  const canvases = useSWR(
    stage === "assets" || pickedCanvas
      ? [owner, projectID, "drama-canvases"]
      : null,
    () => listCanvases({ pid: projectID }),
  );
  const choices = (canvases.data?.items ?? []).filter(
    (c) => c.project_id === projectID && isProjectID(c.id),
  );
  const mainCanvasID = pickedCanvas
    ? choices.find((c) => c.id === pickedCanvas)?.id
    : project.data?.canvas_id;
  const projectSkills = useSWR(
    !accessDenied(project.error) ? [owner, projectID, "agent-skills"] : null,
    () => listAgentSkills({ pid: projectID }),
  );
  const cardSkills = (projectSkills.data ?? []).filter(
    (skill) =>
      skill.enabled &&
      skill.publication !== "withdrawn" &&
      skill.publication !== "superseded" &&
      skill.builtin_name &&
      skill.delivery_kind === "canvas-cards" &&
      (!skill.entries?.length || skill.entries.includes("short-drama")),
  );
  const assetMethod = cardSkills.find((s) => s.builtin_name === assetSkill);
  const shotCardSkill = cardSkills.find(
    (skill) =>
      skill.delivery_kinds?.includes("shot") && skill.delivery_count === 3,
  );
  const variableShots =
    typeof method === "string" &&
    cardSkills.some(
      (skill) =>
        skill.builtin_name === method && skill.delivery_shape === "shot-list",
    );
  const shotCardMatcher: RequiredSkillMatcher = {
    entry: "short-drama",
    delivery_kind: "canvas-cards",
    delivery_count: 3,
    delivery_kind_includes: "shot",
  };

  const needsOutline = tab !== "video";
  const script = useSWR(
    needsOutline && !accessDenied(project.error)
      ? [owner, projectID, "script-workspace"]
      : null,
    async () => {
      const response = await getScriptWorkspace({ pid: projectID });
      if (
        response.state?.project_id !== projectID ||
        !Number.isSafeInteger(response.state.revision) ||
        response.state.revision! < 0
      )
        throw new RequestError("invalid_receipt");
      return response.state;
    },
    { ...liveReadRetry, keepPreviousData: true },
  );
  const scriptVersion =
    script.data?.adopted_version_id ?? script.data?.draft_version_id;
  const outline = useSWR(
    needsOutline && scriptVersion && !script.error && !project.error
      ? [owner, projectID, scriptVersion, "episode-split"]
      : null,
    () => listScriptEpisodes({ pid: projectID, version_id: scriptVersion! }),
    liveReadRetry,
  );
  const sourceRead =
    project.error || script.error || outline.error
      ? () => {
          if (project.error) void project.mutate();
          else if (script.error) void script.mutate();
          else void outline.mutate();
        }
      : script.isLoading || outline.isLoading
        ? ("loading" as const)
        : undefined;
  const episodes =
    outline.data?.episodes
      ?.filter(
        (row): row is typeof row & { id: string } =>
          isProjectID(row.id) &&
          !row.is_delete &&
          row.project_id === projectID &&
          row.script_version_id === scriptVersion &&
          row.split_set_id === outline.data?.head?.confirmed_split_set_id,
      )
      .sort((a, b) => a.span_start! - b.span_start!) ?? [];
  const head =
    !script.error && script.data?.project_id === projectID
      ? (script.data.draft_version_id ?? script.data.adopted_version_id)
      : undefined;
  const bookVersion =
    !outline.error && head === scriptVersion
      ? script.data?.adopted_version_id
      : undefined;
  const linkedIDs = new Set(outline.data?.locked_episode_ids);
  const linkedEpisodes = episodes.filter((episode) =>
    linkedIDs.has(episode.id),
  ).length;
  const library = useLibraryView(
    [
      owner,
      projectID,
      mainCanvasID,
      bookVersion,
      episodes[0]?.split_set_id,
    ].join("/"),
  );
  // Explicit session links always win. Batch episodes remain available in
  // history without taking over the project's creative conversation.
  const resumeConversation =
    !sessionID && !newConversation && !studioInput && !initialSession;
  const resolvingBook =
    resumeConversation && (script.isLoading || outline.isLoading);
  const existingSession = useSWR(
    resumeConversation && !resolvingBook && mainCanvasID && !project.error
      ? [
          owner,
          projectID,
          mainCanvasID,
          "short-drama-conversation",
          bookVersion,
          episodes[0]?.split_set_id,
        ]
      : null,
    async () => {
      const keys =
        bookVersion && episodes.length
          ? await bookRequestKeys(
              { owner, pid: projectID, version: bookVersion },
              episodes.map((e) => e.id),
            )
          : undefined;
      return findCanvasConversation(
        { actorID, scopeID, projectID, canvasID: mainCanvasID! },
        new AbortController().signal,
        keys ? (row) => !isBookSession(row, keys, episodes) : undefined,
      );
    },
  );
  const [preview, setPreview] = useState<{
    canvas: string;
    visible: boolean;
  }>();
  const sourceList = useSWR(
    tab === "assets" && head
      ? [owner, projectID, "script-sources", head, 0, DEFAULT_PAGE_SIZE]
      : null,
    () =>
      listScriptSources({
        pid: projectID,
        version_id: head,
        after: 0,
        limit: DEFAULT_PAGE_SIZE,
      }),
  );
  const scriptTitle =
    sourceList.data?.items?.length === 1 &&
    sourceList.data.next_position === undefined
      ? sourceList.data.items[0].title || project.data?.name || "项目剧本"
      : project.data?.name || "项目剧本";
  const canReadEpisodes =
    !initialExcerpt &&
    studioInput?.kind !== "upload" &&
    !generated &&
    !outline.error &&
    scriptVersion ===
      (script.data?.draft_version_id ?? script.data?.adopted_version_id) &&
    episodes.length > 0;
  const [{ draft, reading }, updateDraft] = useState<StudioDraftState>(() => ({
    draft: createStudioDraft(studioInput),
  }));
  const setDraft = useCallback(
    (draft: StudioDraftState["draft"]) => updateDraft({ draft }),
    [],
  );
  function changeDraft(next: StudioDraftState["draft"]) {
    updateDraft((previous) => editStudioDraft(previous, next, openedEpisode));
  }
  const referenceCopy = useStudioReferenceCopy(
    studioInput,
    projectID,
    owner,
    writable && Boolean(project.data) && project.data?.status !== "archived",
    (assets) => setDraft(createStudioDraft(studioInput, assets)),
  );
  if (accessDenied(project.error) || (project.error && !project.data))
    return (
      <ContentState
        state="error"
        title="无法打开短剧项目"
        actions={<Button onClick={() => void project.mutate()}>重试</Button>}
      />
    );
  if (!project.data)
    return (
      <ContentState
        state="loading"
        loadingLayout="conversation"
        title="正在读取短剧项目"
      />
    );
  const canWrite = writable && project.data.status !== "archived";
  const projectTitle =
    project.data.name === "未命名短剧" && head && !outline.error
      ? (stage === "script" && canReadEpisodes && sourceTitle) ||
        (stage === "assets" && !sourceList.error && scriptTitle) ||
        project.data.name
      : project.data.name;
  const referenceState = !referenceCopy.assets ? (
    !canWrite ? (
      <ContentState state="error" title="当前项目不可写，无法接收参考素材" />
    ) : (
      <ContentState
        state={referenceCopy.error ? "error" : "loading"}
        title={referenceCopy.error || "正在把参考素材保存到本项目"}
        actions={
          referenceCopy.error ? (
            <>
              <Button onClick={referenceCopy.retry}>重试原复制</Button>
              <Button asChild variant="outline">
                <Link href="/assets?view=reference">查看资产转移记录</Link>
              </Button>
            </>
          ) : undefined
        }
      />
    )
  ) : null;

  const canvas = canvasHref(project.data);
  function readEpisode(id: string) {
    if (!episodes.some((e) => e.id === id)) return;
    setOpenedEpisode(id);
    const url = new URL(window.location.href);
    url.searchParams.set("episode", id);
    window.history.replaceState(
      window.history.state,
      "",
      url.pathname + url.search + url.hash,
    );
  }
  const referenceEpisodes =
    bookVersion && !script.error && !project.error
      ? episodes.flatMap(({ id, seq_no, title }) =>
          seq_no && Number.isSafeInteger(seq_no) && seq_no > 0
            ? [{ id, seq_no, title }]
            : [],
        )
      : [];
  const promptText = draftText(draft);
  const taskEpisode =
    episodeTask?.episode_id ??
    linkedEpisodeID(promptText, referenceEpisodes, reading);
  const scriptEpisodes: StudioEpisodes | undefined = referenceEpisodes.length
    ? {
        episodes: referenceEpisodes,
        current: openedEpisode ?? referenceEpisodes[0]?.id,
        detach:
          reading &&
          taskEpisode === reading &&
          !episodeTask &&
          !linkedEpisodeID(promptText, referenceEpisodes)
            ? () => updateDraft(({ draft }) => ({ draft }))
            : undefined,
        read(id, quote) {
          if (locked) {
            toast.info("请等当前操作结束，再跳转剧本。");
            return;
          }
          if (!referenceEpisodes.some((ep) => ep.id === id)) return;
          setBookOpen(false);
          openScript();
          setOpenedEpisode(id);
          navigateReader(id, quote);
          const url = new URL(tabURL("script"), window.location.origin);
          url.searchParams.set("episode", id);
          openStage("script", url.pathname + url.search);
        },
      }
    : undefined;
  const referenceText =
    canWrite &&
    !locked &&
    !method &&
    !segment &&
    !excerpt &&
    !episodeTask &&
    !sheet &&
    !commerce &&
    !referenceState &&
    !resolvingBook &&
    !existingSession.isLoading &&
    !existingSession.error
      ? (text: string) => {
          if (!assistant.current?.appendText(text)) {
            toast.info("请等当前对话准备好后再引用。");
            return false;
          }
          setBookOpen(false);
          setAssistantOpen(true);
          requestPromptFocus((n) => n + 1);
          return true;
        }
      : undefined;
  function proceedEpisode(ep: API.Episode, mode: "agent" | "board") {
    if (
      !ep.id ||
      !ep.seq_no ||
      ep.project_id !== projectID ||
      ep.script_version_id !== script.data?.adopted_version_id
    )
      return;
    if (mode === "agent" && hasStudioDraft(draft)) {
      setAssistantOpen(true);
      requestPromptFocus((n) => n + 1);
      toast.info("输入区还有未发送的内容，请先处理草稿再准备分集分析。");
      return;
    }
    setOpenedEpisode(ep.id);
    if (mode === "board") {
      setEpisodeDetail(true);
      setTimelineID(undefined);
      setBoardID(undefined);
      setClipID(undefined);
      openStage(
        "episodes",
        "/short-drama/" +
          projectID +
          "?tab=episodes&view=episode&episode=" +
          ep.id,
      );
      return;
    }
    const input = emptyPromptDraft();
    input.document.content = [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text:
              "解析剧本第 " +
              ep.seq_no +
              " 集，按原文梳理剧情、人物关系、场景、道具和连续性疑点。只给分析，不生成媒体。",
          },
        ],
      },
    ];
    setNewConversation(true);
    setMethod(undefined);
    setSheet(undefined);
    setProduct(undefined);
    setSegment(undefined);
    setExcerpt(undefined);
    setEpisodeTask(undefined);
    setCanvasSelection(undefined);
    setSessionID(undefined);
    setDraft(input);
    setAssistantOpen(true);
    requestPromptFocus((n) => n + 1);
    const link = new URL(tabURL(tab, false), window.location.origin);
    link.searchParams.set("episode", ep.id);
    window.history.replaceState(null, "", link.pathname + link.search);
  }
  function openStage(next: Tab, url = tabURL(next)) {
    setTab(next);
    if (next === "create") setAssistantOpen(true);
    else if (isMobile) setAssistantOpen(false);
    if (content.current) content.current.scrollTop = 0;
    window.history.replaceState(null, "", url);
  }
  function selectTab(next: Tab) {
    setBookOpen(false);
    if (next !== "create") setChooseSkill(false);
    openStage(next);
  }
  function prepareCards(
    target: string | RequiredSkillMatcher,
    source: string,
    pin?: ScriptExcerpt,
    episode?: { episode_id: string; continuity: string },
    label?: string,
  ) {
    const input = emptyPromptDraft();
    input.document.content = [
      {
        type: "paragraph",
        content: [{ type: "text", text: source }],
      },
    ];
    setCanvasSelection(undefined);
    setDraft(input);
    setNewConversation(true);
    setSegment(undefined);
    setProduct(undefined);
    setShotCount("3");
    setMethod(target);
    setMethodTitle(
      label ??
        (typeof target === "string"
          ? cardSkills.find((s) => s.builtin_name === target)?.name
          : shotCardSkill?.name),
    );
    setExcerpt(pin);
    setSheet(undefined);
    setEpisodeTask(episode);
    setSessionID(undefined);
    setAssistantOpen(true);
    window.history.replaceState(null, "", tabURL(tab, false));
  }
  const scriptDenied = accessDenied(script.error);
  const canvasMode =
    tab === "assets"
      ? assetView === "list"
        ? "library"
        : "canvas"
      : tab === "edit" || tab === "episodes"
        ? tab
        : undefined;
  function boardEpisode(board?: Pick<ProductionBoard, "episode">) {
    const pin = board?.episode;
    return pin &&
      pin.version === scriptVersion &&
      episodes.some((e) => e.id === pin.id)
      ? pin.id
      : undefined;
  }
  function openBoard(
    board?: Pick<ProductionBoard, "id" | "episode">,
    clip?: string,
  ) {
    const url = new URL(tabURL("episodes"), window.location.origin);
    setEpisodeDetail(false);
    url.searchParams.delete("view");
    if (board && board.id !== boardID) {
      setTimelineID(undefined);
      url.searchParams.delete("timeline");
    }
    setBoardID(board?.id);
    setClipID(clip);
    url.searchParams.delete("clip");
    url.searchParams.delete("board");
    if (board) {
      url.searchParams.set("board", board.id);
      if (boardGrid) url.searchParams.set("view", "grid");
      if (clip) url.searchParams.set("clip", clip);
      const episodeID = boardEpisode(board);
      setOpenedEpisode(episodeID);
      if (episodeID) url.searchParams.set("episode", episodeID);
      else url.searchParams.delete("episode");
    }
    if (tab === "episodes" && board?.id === boardID) {
      window.history.replaceState(null, "", url);
    } else openStage("episodes", url.pathname + url.search);
  }
  function switchTimeline(id: string, origin?: TimelineOrigin) {
    const url = new URL(tabURL("edit"), window.location.origin);
    url.searchParams.set("node", id);
    const episode = boardEpisode(origin);
    setTimelineID(id);
    setEpisodeDetail(false);
    setOpenedEpisode(episode);
    setBoardID(origin?.id);
    setClipID(origin?.clipID);
    for (const [key, value] of [
      ["episode", episode],
      ["board", origin?.id],
      ["clip", origin?.clipID],
    ] as const) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    openStage("edit", url.pathname + url.search);
  }
  function openTimeline(scene: DramaStageContext, id: string) {
    switchTimeline(
      id,
      timelineBoardOrigin(
        scene.client.getSnapshot().document ?? scene.graph,
        id,
      ),
    );
  }
  function openAssetList(kind: AssetKind) {
    library.reset();
    setBookOpen(false);
    setAssetView("list");
    setAssetCategory(kind);
    const url = new URL(tabURL("assets"), window.location.origin);
    url.searchParams.set("view", "list");
    url.searchParams.set("category", kind);
    url.searchParams.delete("node");
    openStage("assets", url.pathname + url.search);
  }
  function openCanvas(id?: string, target?: string) {
    setNodeID(id);
    setAutoFocusCanvasNodeID(id);
    setAssetView("canvas");
    const url = new URL(tabURL("assets"), window.location.origin);
    url.searchParams.set("view", "canvas");
    if (target && target !== mainCanvasID) {
      pickCanvas(target);
      setTimelineID(undefined);
      setBoardID(undefined);
      setClipID(undefined);
      url.searchParams.set("canvas", target);
      for (const key of ["timeline", "board", "clip"])
        url.searchParams.delete(key);
    }
    if (id) url.searchParams.set("node", id);
    else url.searchParams.delete("node");
    openStage("assets", url.pathname + url.search);
  }
  const currentSessionID = sessionID ?? existingSession.data ?? undefined;
  function showAgentScene(
    scene: ConversationCanvasSceneSync,
    automatic = false,
  ) {
    if (scene.canvasId !== mainCanvasID) return;
    const focus = isProjectID(scene.focusNodeId)
      ? scene.focusNodeId
      : undefined;
    if (automatic && (isMobile || canvasBusy || stage === "edit" || !focus))
      return;
    const url = new URL(tabURL("assets"), window.location.origin);
    url.searchParams.set("view", "canvas");
    if (currentSessionID) url.searchParams.set("session", currentSessionID);
    // Auto-follow frames the result in chat. Only an explicit jump should
    // reopen a selected node and its editor when this URL is reloaded.
    if (focus && !automatic) url.searchParams.set("node", focus);
    setAgentFocus(
      focus
        ? {
            canvasID: scene.canvasId,
            nodeID: focus,
            request: scene.focusRequest ?? crypto.randomUUID(),
            automatic,
          }
        : undefined,
    );
    setAutoFocusCanvasNodeID(focus);
    setAssetView("canvas");
    openStage("assets", url.pathname + url.search);
  }
  function switchConversation(id?: string) {
    if (locked || (id && id === currentSessionID)) return;
    setBookOpen(false);
    setNewConversation(!id);
    setSessionID(id);
    setLinkedSession(id);
    setProduct(undefined);
    setConversationTitle(undefined);
    setMethod(undefined);
    setSegment(undefined);
    setExcerpt(undefined);
    setSheet(undefined);
    setEpisodeTask(undefined);
    setCanvasSelection(undefined);
    setChooseSkill(false);
    setDraft(
      id
        ? (conversationMemory?.readDraft(projectID + "/" + id) ??
            emptyPromptDraft())
        : emptyPromptDraft(),
    );
    const url = new URL(window.location.href);
    url.searchParams.delete("product");
    if (id) url.searchParams.set("session", id);
    else url.searchParams.delete("session");
    window.history.replaceState(null, "", url);
  }

  const showPreview = preview?.canvas === mainCanvasID && preview?.visible;
  const renderStage = (scene: DramaStageContext) =>
    canvasMode === "library" ? (
      <div ref={library.restore} className={styles.libraryPage}>
        <ProductionAssets
          view={library}
          scene={scene}
          onBoard={openBoard}
          onTimeline={(id) => openTimeline(scene, id)}
          actorID={actorID}
          scopeID={scopeID}
          canvasID={mainCanvasID ?? undefined}
          episodes={episodes}
          onCanvas={(id, request, targetCanvasID) => {
            library.remember(content.current);
            if (targetCanvasID && targetCanvasID !== mainCanvasID) {
              pickCanvas(targetCanvasID);
              setTimelineID(undefined);
              setBoardID(undefined);
              setClipID(undefined);
            }
            pendingCreation.current = request;
            setNodeID(id);
            setAutoFocusCanvasNodeID(id);
            setAssetView("canvas");
            const url = new URL(window.location.href);
            url.searchParams.set("view", "canvas");
            if (targetCanvasID && targetCanvasID !== mainCanvasID) {
              url.searchParams.set("canvas", targetCanvasID);
              url.searchParams.delete("timeline");
              url.searchParams.delete("board");
              url.searchParams.delete("clip");
            }
            if (id) url.searchParams.set("node", id);
            else url.searchParams.delete("node");
            window.history.replaceState(null, "", url);
          }}
          onReference={referenceText}
          onGenerate={(prompt, intent) => {
            if (locked) {
              toast.info("请等当前操作结束，再准备新的制作任务。");
              return;
            }
            setAssistantOpen(true);
            requestPromptFocus((n) => n + 1);
            if (hasStudioDraft(draft)) {
              toast.info("输入区还有未发送的内容，请先处理草稿再准备设定图。");
              return;
            }
            // Never append an asset order to another run, reference or draft.
            switchConversation();
            const input = emptyPromptDraft();
            input.document.content = [
              { type: "paragraph", content: [{ type: "text", text: prompt }] },
            ];
            setDraft(input);
            setSheet(intent);
          }}
          active={tab === "assets" && assetView === "list"}
          category={assetCategory}
          onCategory={(value) => {
            setAssetCategory(value);
            const url = new URL(window.location.href);
            if (value === "all") url.searchParams.delete("category");
            else url.searchParams.set("category", value);
            window.history.replaceState(null, "", url);
          }}
          version={scriptVersion}
          assetTitle={scriptTitle}
          scriptHead={script.error ? undefined : script.data}
          onScript={() => {
            openScript();
            selectTab("script");
          }}
          projectID={projectID}
          owner={owner}
          writable={canWrite && !agentLocked}
          onLock={setAssetsLocked}
        />
      </div>
    ) : (
      <ProductionStoryboards
        scene={{ ...scene, writable: scene.writable && canWrite }}
        projectID={projectID}
        episodes={episodes}
        version={scriptVersion}
        boardID={boardID}
        clipID={clipID}
        grid={boardGrid}
        onGrid={(grid) => {
          setBoardGrid(grid);
          const url = new URL(window.location.href);
          if (grid) url.searchParams.set("view", "grid");
          else url.searchParams.delete("view");
          window.history.replaceState(null, "", url);
        }}
        toolbar={collaborationSlot}
        locked={locked}
        onBoard={openBoard}
        onCanvas={openCanvas}
        onTimeline={(id) => openTimeline(scene, id)}
        onScript={() => {
          openScript();
          selectTab("script");
        }}
        detail={episodeDetail && !!scriptVersion}
        renderEpisodes={(storyboard, createBoard) =>
          scriptDenied || (script.error && !script.data) ? (
            <ContentState
              state="error"
              title="无法读取分集剧本"
              actions={
                <Button onClick={() => void script.mutate()}>重试</Button>
              }
            />
          ) : script.data && !scriptVersion ? null : script.data &&
            project.data?.canvas_id ? (
            <EpisodeProduction
              storyboard={storyboard}
              createBoard={createBoard}
              detail={episodeDetail}
              onBack={() => {
                setEpisodeDetail(false);
                const url = new URL(tabURL("episodes"), window.location.origin);
                url.searchParams.delete("view");
                window.history.replaceState(null, "", url);
              }}
              project={project.data}
              owner={owner}
              projectID={projectID}
              canvasID={project.data.canvas_id}
              head={script.data}
              selectedEpisode={openedEpisode}
              onOpenSession={(id) => {
                setLinkedSession(id);
                setProduct(undefined);
                setSessionID(id);
                setMethod(undefined);
                setSegment(undefined);
                setSheet(undefined);
                setEpisodeTask(undefined);
                setExcerpt(undefined);
                setChooseSkill(false);
                setDraft(emptyPromptDraft());
                openStage(
                  "create",
                  `/short-drama/${projectID}?tab=create&session=${id}`,
                );
              }}
              onSelectEpisode={(id, detail = false) => {
                setEpisodeDetail(detail);
                setOpenedEpisode(id);
                const url = new URL(tabURL("episodes"), window.location.origin);
                if (openedEpisode !== id) {
                  setTimelineID(undefined);
                  url.searchParams.delete("timeline");
                }
                url.searchParams.set("episode", id);
                if (detail) url.searchParams.set("view", "episode");
                else url.searchParams.delete("view");
                window.history.replaceState(null, "", url);
              }}
              onOpenCanvas={(episode) => {
                setOpenedEpisode(episode);
                setTimelineID(undefined);
                setNodeID(undefined);
                setAutoFocusCanvasNodeID(undefined);
                pickCanvas(undefined);
                setBoardID(undefined);
                setClipID(undefined);
                setAssetView("canvas");
                openStage(
                  "assets",
                  `/short-drama/${projectID}?tab=assets&view=canvas&episode=${episode}`,
                );
              }}
              onOpenTimeline={(id, episode) => {
                setOpenedEpisode(episode);
                setTimelineID(id);
                pickCanvas(undefined);
                setBoardID(undefined);
                setClipID(undefined);
                openStage(
                  "edit",
                  `/short-drama/${projectID}?tab=edit&node=${id}&episode=${episode}`,
                );
              }}
              onOpenScript={() => {
                openScript();
                selectTab("script");
              }}
              onOpenAssets={() => {
                library.reset();
                setAssetView("list");
                setAssetCategory("character");
                const url = new URL(tabURL("assets"), window.location.origin);
                url.searchParams.set("view", "list");
                url.searchParams.set("category", "character");
                openStage("assets", url.pathname + url.search);
              }}
              onLock={setEpisodeLocked}
              writable={canWrite}
              onChange={script.mutate}
              onEpisode={(title, pin) =>
                prepareCards(
                  shotCardSkill?.builtin_name ?? shotCardMatcher,
                  "为《" + title + "》制作尚未完成的各场分镜。",
                  undefined,
                  pin,
                  shotCardSkill?.name,
                )
              }
              onPrepare={(title, source) =>
                prepareCards(
                  shotCardSkill?.builtin_name ?? shotCardMatcher,
                  "制作本场三镜：" + title,
                  source,
                  undefined,
                  shotCardSkill?.name,
                )
              }
            />
          ) : (
            <ContentState
              state="loading"
              loadingLayout="detail"
              title="正在读取分集剧本"
            />
          )
        }
      />
    );
  const projectSettings = stage !== "edit" && (
    <DramaSettings
      project={project.data}
      owner={{ actorId: actorID, scopeId: scopeID }}
      disabled={!canWrite || locked}
      refresh={() => project.mutate(readCurrentProject, { revalidate: false })}
    />
  );
  return (
    <DramaWorkspaceLayout
      assistantID={assistantID}
      assistantTrigger={assistantTrigger}
      assetView={
        stage === "assets" ? (mainCanvasID ? assetView : "list") : undefined
      }
      open={assistantOpen}
      onOpenChange={setAssistantOpen}
      mobile={isMobile}
      stageRef={content}
      inspectorRef={setInspector}
      scopeID={scopeID}
      locked={locked}
      navigation={
        <Sidebar
          role="navigation"
          aria-label="短剧创作流程"
          collapsible="none"
          className={styles.rail}
        >
          <SidebarHeader className="items-center px-0">
            <Button asChild variant="ghost" size="icon-lg">
              <Link
                href="/short-drama"
                aria-label="短剧首页"
                title="短剧首页"
                onClick={(event) => {
                  if (locked) event.preventDefault();
                }}
              >
                <BrandMark />
              </Link>
            </Button>
          </SidebarHeader>
          <SidebarContent>
            <TooltipProvider>
              <SidebarMenu className="items-center gap-3">
                {stages.map(([value, label, Icon]) => (
                  <SidebarMenuItem key={value}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <SidebarMenuButton
                          className="size-10 justify-center rounded-lg"
                          data-project-stage={value}
                          aria-label={label}
                          aria-current={stage === value ? "step" : undefined}
                          isActive={stage === value}
                          disabled={locked}
                          onClick={() => selectTab(value)}
                        >
                          <Icon />
                        </SidebarMenuButton>
                      </TooltipTrigger>
                      <TooltipContent side="right">{label}</TooltipContent>
                    </Tooltip>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
              <DramaRailTools
                projectID={projectID}
                canvasID={mainCanvasID ?? undefined}
                writable={canWrite}
                locked={locked}
                onLocate={(id) => openCanvas(id)}
              />
            </TooltipProvider>
          </SidebarContent>
          <TooltipProvider>
            <DramaRailHelp />
          </TooltipProvider>
        </Sidebar>
      }
      settings={
        canvasMode === "canvas" && mainCanvasID ? null : projectSettings
      }
      projectToolbar={
        <>
          {!(tab === "episodes" && boardID) && (
            <Typeset
              as="h1"
              className={cn(
                "min-w-0 truncate font-medium",
                stage === "assets"
                  ? "max-w-24 @7xl/stage:max-w-28"
                  : "max-w-64",
                stage === "assets" && "@max-2xl/stage:sr-only",
                stage === "edit" && "@max-xs/stage:sr-only",
              )}
              title={projectTitle}
            >
              {projectTitle}
            </Typeset>
          )}
          {studioInput?.kind === "redraw" && studioInput.needsFile && (
            <Typeset as="span" role="status">
              本机文件未上传，请重新选择
            </Typeset>
          )}
          {stage === "assets" && (
            <div
              className={cn(
                "flex max-w-full min-w-0 items-center justify-self-start rounded-lg border p-0.5",
                canvasMode === "canvas" && "bg-background",
              )}
            >
              <ToggleGroup
                type="single"
                value={assetView}
                aria-label="资产视图"
                size="sm"
                disabled={locked}
                onValueChange={(value) => {
                  if (value === "list" || value === "canvas") {
                    setBookOpen(false);
                    if (value === assetView) return;
                    if (value === "canvas") library.remember(content.current);
                    pendingCreation.current = undefined;
                    setNodeID(undefined);
                    setAutoFocusCanvasNodeID(undefined);
                    setAgentFocus(undefined);
                    setAssetView(value);
                    const url = new URL(window.location.href);
                    url.searchParams.set("view", value);
                    url.searchParams.delete("node");
                    window.history.replaceState(null, "", url);
                  }
                }}
              >
                <ToggleGroupItem value="list">
                  <LayoutGrid data-icon="inline-start" />
                  <span className="@max-2xl/stage:sr-only">列表</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="canvas">
                  <Frame data-icon="inline-start" />
                  <span className="@max-2xl/stage:sr-only">画布</span>
                </ToggleGroupItem>
              </ToggleGroup>
              {mainCanvasID && (
                <OptionSelect
                  label="切换画布"
                  size="sm"
                  className="max-w-24 min-w-0 rounded-none border-0 border-l bg-transparent px-2 text-muted-foreground shadow-none @7xl/stage:max-w-32 dark:bg-transparent"
                  disabled={locked}
                  value={mainCanvasID}
                  options={(choices.length
                    ? choices
                    : [{ id: mainCanvasID, name: "未命名画布" }]
                  ).map((c) => ({
                    value: c.id!,
                    label: c.name || "未命名画布",
                  }))}
                  onValueChange={(value) => {
                    pickCanvas(value);
                    setTimelineID(undefined);
                    setBoardID(undefined);
                    setClipID(undefined);
                    setNodeID(undefined);
                    setAutoFocusCanvasNodeID(undefined);
                    setCanvasMentions(undefined);
                    setCanvasSelection(undefined);
                    setAssetView("canvas");
                    setSessionID(undefined);
                    const url = new URL(window.location.href);
                    url.searchParams.set("view", "canvas");
                    url.searchParams.set("canvas", value);
                    url.searchParams.delete("timeline");
                    url.searchParams.delete("board");
                    url.searchParams.delete("clip");
                    url.searchParams.delete("node");
                    window.history.replaceState(null, "", url);
                  }}
                />
              )}
            </div>
          )}
          {canWrite &&
            stage === "assets" &&
            bookVersion &&
            episodes.length > 0 && (
              <Button
                ref={bookTrigger}
                size={canvasMode === "canvas" ? "icon-sm" : "sm"}
                variant="ghost"
                aria-label="全剧拆解"
                title="全剧拆解"
                disabled={locked}
                onClick={openBook}
                aria-expanded={bookOpen && assistantOpen}
                aria-controls={assistantID}
              >
                <BookOpen />
                {canvasMode !== "canvas" && (
                  <span className="@max-5xl/stage:sr-only">全剧拆解</span>
                )}
              </Button>
            )}
          {stage === "edit" && (
            <OptionSelect
              label="剪辑工具"
              disabled={locked}
              value={tab}
              options={[
                { value: "edit", label: "多轨编辑器" },
                { value: "video", label: "转绘" },
              ]}
              onValueChange={(value) =>
                selectTab(value === "video" ? "video" : "edit")
              }
            />
          )}
          {canvasMode && (
            <Toolbar
              ref={canvasMode === "canvas" ? undefined : setCollaborationSlot}
              className={cn(
                "min-w-0 gap-1 empty:hidden",
                (canvasMode === "canvas" || canvasMode === "library") &&
                  "min-h-8 max-w-full flex-1 [scrollbar-width:none] overflow-x-auto @max-2xl/stage:order-last @max-2xl/stage:basis-full",
                canvasMode === "canvas" &&
                  "@max-3xl/stage:order-last @max-3xl/stage:basis-full",
                canvasMode === "episodes" &&
                  "max-w-full flex-1 [scrollbar-width:none] overflow-x-auto @max-2xl/stage:has-[button]:order-last @max-2xl/stage:has-[button]:basis-full",
                canvasMode === "edit" && "flex-1 @max-5xl/stage:contents",
              )}
              data-stage-toolbar={canvasMode}
            >
              {canvasMode === "canvas" && (
                <>
                  <div
                    ref={setCollaborationSlot}
                    className="flex min-w-9 flex-1 items-center"
                  />
                  {mainCanvasID && projectSettings}
                  <div
                    ref={setShareSlot}
                    className="flex shrink-0 items-center gap-1 empty:hidden"
                  />
                </>
              )}
            </Toolbar>
          )}
        </>
      }
      assistantToolbar={
        <DramaAssistantToolbar
          projectID={projectID}
          actorID={actorID}
          scopeID={scopeID}
          sessionID={currentSessionID}
          title={conversationTitle || projectTitle}
          locked={locked}
          writable={canWrite}
          book={
            canWrite && bookVersion && episodes.length
              ? { version: bookVersion, episodes, open: openBook }
              : undefined
          }
          onSelect={switchConversation}
          onRename={setConversationTitle}
        />
      }
      assistant={
        <>
          {existingSession.error && (
            <ContentState
              state="error"
              title="无法读取短剧对话"
              actions={
                <Button onClick={() => void existingSession.mutate()}>
                  重试
                </Button>
              }
            />
          )}
          {referenceState ?? (
            <>
              {commerce && (
                <CommerceVersion
                  owner={owner}
                  pid={projectID}
                  chosen={product}
                  current={selectedProduct}
                  suggestedImage={productReference(
                    studioInput,
                    referenceCopy.assets,
                    projectID,
                  )}
                  disabled={!canWrite || locked}
                  onChoose={(id) => {
                    if (id === product) return;
                    setNewConversation(true);
                    setLinkedSession(undefined);
                    setSessionID(undefined);
                    setConversationTitle(undefined);
                    setChooseSkill(false);
                    setProduct(id);
                    const url = new URL(window.location.href);
                    url.searchParams.delete("session");
                    if (id) url.searchParams.set("product", id);
                    else url.searchParams.delete("product");
                    window.history.replaceState(null, "", url);
                  }}
                />
              )}
              {method && (
                <Typeset variant="body" role="status" className="mb-2">
                  {episodeTask
                    ? "整集分镜"
                    : methodTitle ||
                      (typeof method === "string"
                        ? (cardSkills.find((s) => s.builtin_name === method)
                            ?.name ?? method)
                        : (shotCardSkill?.name ?? "画布交付"))}{" "}
                </Typeset>
              )}
              {variableShots && excerpt && (
                <Field orientation="horizontal" className="mb-2">
                  <FieldLabel htmlFor={assistantID + "-count"}>
                    分镜数量
                  </FieldLabel>
                  <Input
                    id={assistantID + "-count"}
                    type="number"
                    className="w-24"
                    min={1}
                    max={100}
                    step={1}
                    disabled={agentLocked}
                    value={shotCount}
                    onChange={(e) => setShotCount(e.target.value)}
                  />
                </Field>
              )}
              {segment && (
                <div className="mb-2 flex min-w-0 items-center gap-2 text-sm">
                  <Typeset as="span" className="truncate">
                    第 {segment.episode} 集 · {segment.start_ms / 1000}–
                    {segment.end_ms / 1000} 秒
                  </Typeset>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={agentLocked}
                    onClick={() => {
                      setMethod(undefined);
                      setSegment(undefined);
                      setDraft(emptyPromptDraft());
                    }}
                  >
                    清空片段草稿
                  </Button>
                </div>
              )}
              {sheet && (
                <div className="mb-2 flex min-w-0 items-center gap-2 text-sm">
                  <Typeset as="span" className="truncate">
                    {sheet.label} · 三视图
                  </Typeset>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={agentLocked}
                    onClick={() => setSheet(undefined)}
                  >
                    移除目标
                  </Button>
                </div>
              )}
              <ConversationWorkspace
                ref={assistant}
                characterSheet={sheet?.target}
                promptFocusRequest={
                  assistantOpen ? promptFocusRequest : undefined
                }
                initialPreferencesOpen={
                  studioInput?.kind === "create" &&
                  !!studioInput.openPreferences &&
                  !sessionID
                }
                initialSkillsOpen={
                  !commerce && chooseSkill && !sessionID && !method
                }
                requiredPackage={commerce ? "product-script" : method}
                creativeBriefID={selectedProduct?.id}
                scriptEpisodes={scriptEpisodes}
                studioContext={
                  segment
                    ? { source_segment: segment }
                    : taskEpisode
                      ? { episode_id: taskEpisode }
                      : {}
                }
                onEpisodeProgress={refreshEpisodeProgress}
                onOpenEpisode={(id) => {
                  setTimelineID(undefined);
                  setOpenedEpisode(id);
                  setEpisodeDetail(true);
                  setBoardID(undefined);
                  setClipID(undefined);
                  openStage(
                    "episodes",
                    `/short-drama/${projectID}?${new URLSearchParams({ tab: "episodes", view: "episode", episode: id })}`,
                  );
                }}
                scriptEpisode={episodeTask}
                scriptExcerpt={excerpt}
                cardCount={
                  variableShots && excerpt ? Number(shotCount) : undefined
                }
                panel
                compactEntry
                onSessionTitleChange={setConversationTitle}
                restorePromptAfterScene={
                  assistantOpen && !isMobile && !canvasBusy && stage !== "edit"
                }
                onCanvasSceneApplied={(scene) => showAgentScene(scene, true)}
                onOpenCanvasScene={(scene) => showAgentScene(scene)}
                panelEmptyMessage="和短剧助手聊聊创作想法"
                panelTask={
                  canWrite
                    ? {
                        open: bookOpen,
                        navigation: bookNavigation,
                        method: assetMethod,
                        content: (
                          <BookAssetsTask
                            key={[
                              owner,
                              projectID,
                              scriptVersion,
                              episodes[0]?.split_set_id,
                            ].join("/")}
                            open={bookOpen && assistantOpen}
                            navigation={bookNavigation}
                            onTaskChange={setHasBookTask}
                            onOpenChange={(next) => {
                              setBookOpen(next);
                              if (next) setAssistantOpen(true);
                              else if (!isMobile)
                                bookTrigger.current?.focus({
                                  preventScroll: true,
                                });
                            }}
                            inspector={inspector}
                            owner={owner}
                            pid={projectID}
                            canvas={project.data.canvas_id ?? undefined}
                            styleID={project.data.style_preset_id ?? undefined}
                            version={bookVersion}
                            sourceRead={sourceRead}
                            digest={assetMethod?.resource_hash}
                            episodes={episodes}
                            onLibrary={openAssetList}
                            onProduced={(target) => {
                              setBookOpen(false);
                              openCanvas(undefined, target);
                            }}
                            onScript={(id, quote) => {
                              setBookOpen(false);
                              openScript();
                              const url = new URL(
                                tabURL("script"),
                                window.location.origin,
                              );
                              if (id) {
                                setOpenedEpisode(id);
                                navigateReader(id, quote);
                                url.searchParams.set("episode", id);
                              }
                              openStage("script", url.pathname + url.search);
                            }}
                          />
                        ),
                      }
                    : undefined
                }
                panelWelcome={
                  !resolvingBook &&
                  !existingSession.isLoading &&
                  !method &&
                  !commerce &&
                  !sheet &&
                  !excerpt &&
                  !studioInput &&
                  !segment &&
                  !episodeTask &&
                  !canvasSelection
                    ? (choose) => (
                        <DramaWelcome
                          stage={stage}
                          confirmedEpisodes={
                            canWrite && bookVersion ? episodes.length : 0
                          }
                          linkedEpisodes={linkedEpisodes}
                          currentEpisode={
                            referenceEpisodes.find(
                              (e) => e.id === scriptEpisodes?.current,
                            )?.seq_no
                          }
                          hasBookTask={hasBookTask}
                          onChoose={(prompt, skill) => {
                            if (canWrite && skill.builtinName === assetSkill)
                              openBook();
                            else choose(prompt, skill);
                          }}
                        />
                      )
                    : undefined
                }
                canvasContextIDs={
                  canvasSelection?.canvas_id === mainCanvasID
                    ? canvasSelection?.node_ids
                    : undefined
                }
                canvasMentions={
                  canvasMode && canvasMentions?.canvasID === mainCanvasID
                    ? canvasMentions
                    : undefined
                }
                useReplyLabel="带入剧本草稿"
                ownerKey={owner}
                projectID={projectID}
                sessionID={sessionID ?? existingSession.data ?? undefined}
                canvasID={
                  linkedSession && sessionID === linkedSession
                    ? undefined
                    : (mainCanvasID ?? undefined)
                }
                writable={canWrite}
                enabled={
                  canWrite &&
                  !resolvingBook &&
                  !existingSession.isLoading &&
                  !existingSession.error
                }
                initialDraft={draft}
                onDraftChange={changeDraft}
                onChooseProject={noProjectChange}
                onBookAssets={
                  canWrite && (stage === "script" || stage === "assets")
                    ? openBook
                    : undefined
                }
                onLock={setAgentLocked}
                onAccepted={(id) => {
                  setBookOpen(false);
                  setCanvasSelection((current) =>
                    current === canvasSelection ? undefined : current,
                  );
                  if (segment) {
                    setSegment(undefined);
                    setMethod(undefined);
                  }
                  setSheet(undefined);
                  setChooseSkill(false);
                  if (studioInput?.kind === "create") consume();
                  setSessionID(id);
                  window.history.replaceState(
                    null,
                    "",
                    `/short-drama/${projectID}?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(window.location.search)), tab, session: id })}`,
                  );
                }}
                replyAction={(text) => (
                  <ScriptResultLinks
                    text={text}
                    onAvailable={
                      studioInput?.kind === "create" && !resultText && !method
                        ? setResultText
                        : undefined
                    }
                    onOpen={() => {
                      setResultText(text);
                      setShowScriptEditor(false);
                      openScript();
                      selectTab("script");
                      if (isMobile) setAssistantOpen(false);
                    }}
                  />
                )}
                onUseReply={
                  canWrite
                    ? (text) => {
                        setResultText(text);
                        setGenerated(scriptResult(text)["剧本正文"] ?? text);
                        setShowScriptEditor(true);
                        openScript();
                        if (isMobile) setAssistantOpen(false);
                        selectTab("script");
                      }
                    : undefined
                }
              />
            </>
          )}
        </>
      }
    >
      {" "}
      {canvasMode &&
        !mainCanvasID &&
        (canvases.isLoading ? (
          <CanvasRefreshShell message="正在读取画布" />
        ) : (
          <ContentState
            state="error"
            title="当前画布不可用"
            actions={
              <Button
                onClick={() => {
                  pickCanvas(undefined);
                  setBoardID(undefined);
                  setClipID(undefined);
                  setTimelineID(undefined);
                  setNodeID(undefined);
                  setAutoFocusCanvasNodeID(undefined);
                  setAssetView("list");
                  setAssetCategory("all");
                  openStage(
                    "assets",
                    "/short-drama/" + projectID + "?tab=assets&view=list",
                  );
                }}
              >
                回到主画布
              </Button>
            }
          />
        ))}
      {canvasMode && mainCanvasID && (
        <>
          {canvasMode === "canvas" && (
            <AssetTree
              script={
                head
                  ? {
                      title: scriptTitle,
                      show: () =>
                        setPreview({ canvas: mainCanvasID, visible: true }),
                    }
                  : undefined
              }
              locked={locked}
              context={
                canvasMentions?.canvasID === mainCanvasID
                  ? canvasMentions
                  : undefined
              }
              focus={(id) => setAutoFocusCanvasNodeID(id)}
            />
          )}
          <ProjectCanvas
            key={mainCanvasID}
            dramaCanvasStart={
              script.isLoading ||
              (head && outline.isLoading) ? null : canWrite &&
                bookVersion &&
                episodes.length ? (
                <ProductionStart
                  key={bookVersion}
                  owner={owner}
                  projectID={projectID}
                  onLibrary={openAssetList}
                  onBook={openBook}
                />
              ) : undefined
            }
            dramaScript={
              canvasMode === "canvas" && head && showPreview ? (
                <ScriptAsset
                  key={mainCanvasID + head}
                  scope={[owner, projectID, head]}
                  title={scriptTitle}
                  adopted={head === script.data?.adopted_version_id}
                  initial={openedEpisode}
                  episodes={
                    head === scriptVersion && !outline.error ? episodes : []
                  }
                  locked={locked}
                  pending={outline.isLoading}
                  failed={!!outline.error}
                  close={() =>
                    setPreview({ canvas: mainCanvasID, visible: false })
                  }
                  open={(id) => {
                    openScript();
                    const url = new URL(
                      tabURL("script"),
                      window.location.origin,
                    );
                    if (id) {
                      setOpenedEpisode(id);
                      navigateReader();
                      url.searchParams.set("episode", id);
                    }
                    openStage("script", url.pathname + url.search);
                  }}
                />
              ) : undefined
            }
            renderDramaStage={renderStage}
            dramaBoardID={boardID}
            onTimelineChange={switchTimeline}
            onDramaCanvas={() => openCanvas()}
            projectID={projectID}
            canvasID={mainCanvasID}
            actorID={actorID}
            scopeID={scopeID}
            initialNodeID={
              canvasMode === "edit"
                ? timelineID
                : (autoFocusCanvasNodeID ?? nodeID)
            }
            dramaView={canvasMode}
            dramaEpisodes={episodes.map((row, index) => ({
              id: row.id,
              number: row.seq_no ?? index + 1,
            }))}
            takeLibraryCreation={
              canvasMode === "canvas" ? takeLibraryCreation : undefined
            }
            collaborationSlot={collaborationSlot}
            shareSlot={shareSlot}
            onBusyChange={setCanvasBusy}
            onCanvasMentionsChange={setCanvasMentions}
            projectAssistant={
              canvasMode === "canvas"
                ? {
                    open: assistantOpen,
                    panelID: assistantID,
                    trigger: assistantTrigger,
                    focus:
                      agentFocus?.canvasID === mainCanvasID
                        ? agentFocus
                        : undefined,
                  }
                : undefined
            }
            onOpenProjectAgent={(selected) => {
              // Locating an agent result is navigation. Explicit selections
              // remain removable context, with no mandatory skill picker.
              const selection =
                selected?.node_ids.length === 1 &&
                selected.node_ids[0] === agentFocus?.nodeID &&
                !canvasMentions?.nodes.find(
                  (node) => node.id === agentFocus?.nodeID,
                )?.textNode
                  ? undefined
                  : selected;
              if (selection) {
                setSheet(undefined);
                setEpisodeTask(undefined);
                setExcerpt(undefined);
                setMethodTitle(undefined);
                if (commerce) {
                  const url = new URL(window.location.href);
                  url.searchParams.delete("product");
                  window.history.replaceState(null, "", url);
                }
                setProduct(undefined);
                setSegment(undefined);
                setMethod(undefined);
              }
              setCanvasSelection(selection);
              setBookOpen(false);
              setAssistantOpen(true);
              requestPromptFocus((request) => request + 1);
            }}
          />
        </>
      )}
      <div
        hidden={stage !== "script"}
        className={styles.scriptWorkspace}
        data-book={canReadEpisodes || undefined}
      >
        <Sidebar
          role="navigation"
          collapsible="none"
          hidden={!showDirectory}
          className={styles.directory}
          aria-label="剧本目录"
        >
          <SidebarHeader className="flex-row items-center justify-between">
            <Typeset
              as="h2"
              className="text-(length:--ui-text-prompt) leading-(--ui-leading-section) font-medium"
            >
              目录
            </Typeset>
            <IconAction
              className="size-7"
              label="收起目录"
              icon={PanelRightOpen}
              onClick={() => setShowDirectory(false)}
            />
          </SidebarHeader>
          <SidebarContent className="overflow-x-hidden">
            {(!canReadEpisodes || previewSource) && (
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={!previewSource}
                    disabled={locked}
                    onClick={openScript}
                  >
                    <BookOpen />
                    <Typeset as="span">剧本</Typeset>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            )}
            {showDirectory && (
              <SidebarMenu ref={setSourceDirectory} className="min-w-0" />
            )}
          </SidebarContent>
        </Sidebar>
        <div
          ref={scriptViewport}
          data-script-scroll=""
          className={styles.scriptViewport}
        >
          <div className={styles.scriptDocument}>
            {!showDirectory && (
              <Button
                variant="ghost"
                size="sm"
                className="mb-2"
                onClick={() => setShowDirectory(true)}
              >
                展开目录
              </Button>
            )}
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <header
                className={cn(
                  styles.documentHeading,
                  "min-w-0 flex-[1_1_24rem]",
                )}
              >
                <Typeset
                  as="h2"
                  className="text-2xl leading-snug font-semibold text-balance wrap-anywhere"
                >
                  {previewSource ||
                    (canReadEpisodes
                      ? "剧本 · " + (sourceTitle || project.data.name)
                      : "剧本")}
                </Typeset>
                {!previewSource && !result["剧本正文"] && canReadEpisodes && (
                  <Typeset variant="muted" className="mt-2">
                    {bookVersion ? "已确认" : "草稿"} · {episodes.length} 集正文
                    {outline.data?.locked_episode_ids?.length
                      ? ` · ${outline.data.locked_episode_ids.length} 集已锁定`
                      : null}
                  </Typeset>
                )}
                {!previewSource && result["剧本正文"] && (
                  <Typeset variant="caption" className="mt-2">
                    本次生成 {Array.from(result["剧本正文"]).length} 字
                  </Typeset>
                )}
                {!previewSource &&
                  !canReadEpisodes &&
                  !result["剧本正文"] &&
                  script.data && (
                    <Typeset variant="caption" className="mt-2">
                      {!scriptVersion
                        ? "暂无剧本"
                        : episodes.length
                          ? "共 " +
                            episodes.length +
                            " 集 · " +
                            episodes
                              .reduce(
                                (n, e) =>
                                  n + (e.span_end ?? 0) - (e.span_start ?? 0),
                                0,
                              )
                              .toLocaleString("zh-CN") +
                            " 字"
                          : script.data.adopted_version_id
                            ? "已采用"
                            : "剧本草稿"}
                    </Typeset>
                  )}
              </header>
              {scriptVersion &&
                !previewSource &&
                (!result["剧本正文"] || showScriptEditor) && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div ref={setScriptActions} className="contents" />
                  </div>
                )}
            </div>
            {result["剧本正文"] && !showScriptEditor && !previewSource && (
              <>
                <Textarea
                  aria-label="生成的剧本正文"
                  readOnly
                  value={result["剧本正文"]}
                  className={styles.manuscript}
                />
                {canWrite && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setGenerated(result["剧本正文"]!);
                      setShowScriptEditor(true);
                    }}
                  >
                    带入剧本草稿
                  </Button>
                )}
              </>
            )}
            <div
              hidden={
                !!result["剧本正文"] && !showScriptEditor && !previewSource
              }
            >
              {scriptDenied || (script.error && !script.data) ? (
                <ContentState
                  state="error"
                  title="无法读取剧本"
                  actions={
                    <Button onClick={() => void script.mutate()}>重试</Button>
                  }
                />
              ) : script.data ? (
                <ScriptPanel
                  onAnalysis={proceedEpisode}
                  lockedEpisodes={episodes.filter((e) =>
                    outline.data?.locked_episode_ids?.includes(e.id),
                  )}
                  initialExcerpt={initialExcerpt}
                  active={
                    stage === "script" &&
                    (!result["剧本正文"] || showScriptEditor || !!previewSource)
                  }
                  projectID={projectID}
                  owner={owner}
                  head={script.data}
                  writable={canWrite}
                  generatedText={generated}
                  initialInput={
                    studioInput?.kind === "upload" ? studioInput : undefined
                  }
                  readerNavigation={readerNavigation}
                  episodeDirectory={{
                    episodes,
                    sceneCounts,
                    current: openedEpisode ?? episodes[0]?.id,
                    select: (id) => {
                      readEpisode(id);
                      navigateReader();
                    },
                  }}
                  episodeReader={
                    canReadEpisodes && scriptVersion
                      ? (onReview) => (
                          <ScriptWorkflow
                            initialID={openedEpisode}
                            onReference={
                              bookVersion ? referenceText : undefined
                            }
                            onSceneCounts={setSceneCounts}
                            onReview={
                              scriptVersion ===
                                script.data?.adopted_version_id && !locked
                                ? onReview
                                : undefined
                            }
                            onRead={readEpisode}
                            proceed={
                              scriptVersion ===
                                script.data?.adopted_version_id && !locked
                                ? proceedEpisode
                                : undefined
                            }
                            lockedIDs={outline.data?.locked_episode_ids}
                            key={
                              scriptVersion + ":" + episodes[0]?.split_set_id
                            }
                            navigation={readerNavigation}
                            passage={passage}
                            episodes={episodes}
                            owner={owner}
                            projectID={projectID}
                            version={scriptVersion}
                          />
                        )
                      : undefined
                  }
                  assetAction={
                    canWrite &&
                    canReadEpisodes &&
                    bookVersion &&
                    stage === "script" ? (
                      <Button
                        ref={bookTrigger}
                        disabled={locked}
                        onClick={openBook}
                        aria-expanded={bookOpen && assistantOpen}
                        aria-controls={assistantID}
                      >
                        {linkedEpisodes === episodes.length || hasBookTask
                          ? "查看资产拆解"
                          : linkedEpisodes
                            ? "继续资产拆解"
                            : "解析剧本资产"}
                        <ArrowRight data-icon="inline-end" />
                      </Button>
                    ) : null
                  }
                  actionsTarget={scriptActions}
                  onSourceTitle={setSourceTitle}
                  navigationLocked={locked}
                  sourceDirectory={sourceDirectory}
                  previewSource={previewSource}
                  onPreviewSource={(title) => {
                    if (previewSource !== title) {
                      setPreviewSource(title);
                      scriptViewport.current?.scrollTo({ top: 0 });
                    }
                  }}
                  cardSkills={cardSkills}
                  onPrepareCards={
                    canWrite && project.data.canvas_id
                      ? prepareCards
                      : undefined
                  }
                  onConsumed={
                    studioInput?.kind === "upload" ? consume : undefined
                  }
                  onChange={script.mutate}
                  onLock={setScriptLocked}
                />
              ) : (
                <ContentState
                  state="loading"
                  loadingLayout="detail"
                  title="正在读取剧本"
                />
              )}
            </div>
          </div>
        </div>
      </div>
      <div hidden={tab !== "video"} className={styles.stagePage}>
        {studioInput?.kind === "redraw" && referenceState ? (
          referenceState
        ) : (
          <VideoPanel
            active={tab === "video"}
            onEdit={() => selectTab("edit")}
            owner={owner}
            project={project.data}
            writable={canWrite}
            canvas={canvas}
            initialInput={
              studioInput?.kind === "redraw"
                ? studioInput
                : initialVideo
                  ? { style: "", market: "", ...initialVideo }
                  : undefined
            }
            styleAssets={referenceCopy.assets?.filter(
              (asset) => asset.kind === "image",
            )}
            assistantHasDraft={
              !!draftText(draft).trim() ||
              draft.references.length > 0 ||
              !!method ||
              !!sheet
            }
            agentBusy={locked}
            onSegment={({ segment: target, draft: next }) => {
              if (locked || !canWrite) return;
              switchConversation();
              setMethod("video-segment-review");
              setMethodTitle("原片分段核对");
              setSegment(target);
              setDraft(next);
              setAssistantOpen(true);
            }}
            onProgress={recordVideo}
            onConsumed={() => {
              consume();
              videoRefs.current = {};
              if (tab === "video")
                window.history.replaceState(null, "", tabURL("video"));
            }}
            onLock={setVideoLocked}
          />
        )}
      </div>
    </DramaWorkspaceLayout>
  );
}

function ScriptResultLinks({
  text,
  onOpen,
  onAvailable,
}: {
  text: string;
  onOpen: () => void;
  onAvailable?: (text: string) => void;
}) {
  const result = scriptResult(text);
  const body = result["剧本正文"];
  useEffect(() => {
    if (body) onAvailable?.(text);
  }, [body, onAvailable, text]);
  return body ? (
    <Button size="sm" variant="link" onClick={onOpen}>
      剧本正文
    </Button>
  ) : null;
}

const noProjectChange = () => {};
function accessDenied(error: unknown) {
  return (
    error instanceof RequestError && [401, 403, 404].includes(error.status)
  );
}
