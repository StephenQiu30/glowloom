"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import useSWR, { useSWRConfig } from "swr";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { listAgentSkills } from "@/api/agent";
import { AssetTree } from "./asset-tree";
import { listCanvases } from "@/api/canvases";
import { readPromptDraft } from "@/api/promptEditor";
import { readStudioBrief } from "./studio-brief";
import { isProjectID } from "@/components/projects/project";
import { getProject } from "@/api/projects";
import { getScriptWorkspace, listScriptEpisodes } from "@/api/script";
import type { RequiredSkillMatcher } from "@/components/conversations/use-conversation";
import { CanvasApprovalScope } from "@/components/conversations/canvas-approval";
import type { ConversationCanvasSceneSync } from "@/components/conversations/conversation-state";
import { useOptionalSession } from "@/components/auth/session";
import { useLoginDialog } from "@/components/layout/basic-layout";
import {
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
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

import { RequestError } from "@/lib/request";
import { EpisodeProduction } from "./episode-production";
import { DramaSettings } from "./drama-settings";
import { ScriptPanel } from "./script-panel";
import { ScriptEpisodeReader } from "./script-episode-reader";
import { ProductionAssets, type ProductionAssetTab } from "./production-assets";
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
import { createStudioDraft, productReference } from "./studio-draft";
import { CommerceVersion } from "./commerce-version";
import { useBriefs } from "@/components/studios/product";
import { useStudioReferenceCopy } from "./use-studio-reference-copy";

const ConversationWorkspace = dynamic(
  () =>
    import("@/components/conversations/conversation-workspace").then(
      (m) => m.ConversationWorkspace,
    ),
  {
    loading: () => <p role="status">正在打开短剧 Agent…</p>,
  },
);

const ProjectCanvas = dynamic(
  () =>
    import("@/components/canvas/yjs-workspace").then(
      (m) => m.YjsCanvasWorkspace,
    ),
  {
    ssr: false,
    loading: () => <ContentState state="loading" title="正在打开画布" />,
  },
);
const stages = [
  ["script", "剧本", BookOpen],
  ["assets", "制作资产库", FolderClosed],
  ["episodes", "分镜", SquarePlay],
  ["edit", "剪辑", Clapperboard],
] as const;
type Tab = (typeof stages)[number][0] | "create" | "video";

export function DramaProject(props: {
  initialCanvasView?: boolean;
  initialBrief?: string;
  initialProduct?: string;
  initialNode?: string;
  initialEpisode?: string;
  initialExcerpt?: ScriptExcerpt;
  projectID: string;
  initialTab: Tab;
  initialSession?: string;
  initialVideo?: RedrawProgress;
}) {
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

type ProjectProps = {
  initialCanvasView?: boolean;
  initialBrief?: string;
  initialProduct?: string;
  initialNode?: string;
  initialEpisode?: string;
  initialExcerpt?: ScriptExcerpt;
  projectID: string;
  initialTab: Tab;
  initialSession?: string;
  initialVideo?: RedrawProgress;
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

function ProjectWorkspace({
  recovered,
  initialBrief,
  initialProduct,
  initialCanvasView,
  actorID,
  scopeID,
  initialNode,
  initialEpisode,
  initialExcerpt,
  projectID,
  initialTab,
  initialSession,
  owner,
  writable,
  initialVideo,
}: ProjectProps & { recovered?: ReturnType<typeof restoreStudioInput> }) {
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
  const isMobile = useIsMobile();
  const [studioInput] = useState(recovered);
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
    if (keepSession && sessionID) query.set("session", sessionID);
    if (keepSession && product) query.set("product", product);
    if (next === "assets" && assetView === "canvas")
      query.set("view", "canvas");
    if (next === "edit" && nodeID) query.set("node", nodeID);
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
    initialNode || initialCanvasView ? "canvas" : "list",
  );
  const [previewSource, setPreviewSource] = useState<string>();
  function openScript() {
    setPreviewSource(undefined);
    scriptViewport.current?.scrollTo({ top: 0 });
  }
  const [assistantOverride, setAssistantOpen] = useState<boolean | undefined>(
    initialTab === "create" || initialSession ? true : undefined,
  );
  const assistantOpen = assistantOverride ?? !isMobile;
  const assistantID = useId();
  const assistantTrigger = useRef<HTMLButtonElement>(null);
  const [promptFocusRequest, requestPromptFocus] = useState(0);
  const [canvasSelection, setCanvasSelection] = useState<CanvasSelection>();
  const [canvasMentions, setCanvasMentions] = useState<CanvasMentionContext>();
  const [collaborationSlot, setCollaborationSlot] =
    useState<HTMLDivElement | null>(null);
  const [canvasBusy, setCanvasBusy] = useState(false);
  const [assetTab, setAssetTab] = useState<ProductionAssetTab>("character");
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
  const [scriptActions, setScriptActions] = useState<HTMLDivElement | null>(
    null,
  );
  const [nodeID, setNodeID] = useState(initialNode);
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
  const project = useSWR(
    [owner, projectID, "short-drama-project"],
    async () => {
      const detail = await getProject({ pid: projectID });
      const value = requireProject(detail, true);
      if (
        value.id !== projectID ||
        value.is_delete ||
        value.status === "copying"
      )
        throw new RequestError("invalid_receipt");
      return { ...value, description: detail.description };
    },
  );
  const [pickedCanvas, pickCanvas] = useState<string>();
  const canvases = useSWR(
    stage === "assets" ? [owner, projectID, "drama-canvases"] : null,
    () => listCanvases({ pid: projectID }),
  );
  const choices = (canvases.data?.items ?? []).filter(
    (c) => c.project_id === projectID && isProjectID(c.id),
  );
  const mainCanvasID =
    (stage === "assets" && choices.find((c) => c.id === pickedCanvas)?.id) ||
    project.data?.canvas_id;
  const existingSession = useSWR(
    !sessionID &&
      !newConversation &&
      !studioInput &&
      !initialSession &&
      mainCanvasID &&
      !project.error
      ? [owner, projectID, mainCanvasID, "short-drama-conversation"]
      : null,
    () =>
      findCanvasConversation(
        { actorID, scopeID, projectID, canvasID: mainCanvasID! },
        new AbortController().signal,
      ),
  );
  const projectSkills = useSWR(
    !accessDenied(project.error) ? [owner, projectID, "agent-skills"] : null,
    () => listAgentSkills({ pid: projectID }),
  );
  const cardSkills = (projectSkills.data ?? []).filter(
    (skill) =>
      skill.enabled &&
      skill.builtin_name &&
      skill.delivery_kind === "canvas-cards" &&
      (!skill.entries?.length || skill.entries.includes("short-drama")),
  );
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

  const needsOutline = stage === "script" || stage === "assets";
  const script = useSWR(
    (needsOutline || stage === "episodes") && !accessDenied(project.error)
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
    { keepPreviousData: true },
  );
  const scriptVersion =
    script.data?.adopted_version_id ?? script.data?.draft_version_id;
  const outline = useSWR(
    needsOutline && scriptVersion && !script.error && !project.error
      ? [owner, projectID, scriptVersion, "episode-split"]
      : null,
    () => listScriptEpisodes({ pid: projectID, version_id: scriptVersion! }),
  );
  const episodes =
    outline.data?.episodes?.filter(
      (row): row is typeof row & { id: string } =>
        isProjectID(row.id) &&
        !row.is_delete &&
        row.project_id === projectID &&
        row.split_set_id === outline.data?.head?.confirmed_split_set_id,
    ) ?? [];
  const canReadEpisodes =
    !initialExcerpt &&
    studioInput?.kind !== "upload" &&
    !generated &&
    !outline.error &&
    scriptVersion ===
      (script.data?.draft_version_id ?? script.data?.adopted_version_id) &&
    episodes.length > 0;
  const [draft, setDraft] = useState(() => createStudioDraft(studioInput));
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
  function openStage(next: Tab, url = tabURL(next)) {
    setTab(next);
    if (next === "create") setAssistantOpen(true);
    else if (isMobile) setAssistantOpen(false);
    if (content.current) content.current.scrollTop = 0;
    window.history.replaceState(null, "", url);
  }
  function selectTab(next: Tab) {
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
    tab === "edit"
      ? "edit"
      : tab === "assets" && assetView === "canvas"
        ? "canvas"
        : undefined;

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
    if (focus) url.searchParams.set("node", focus);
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

  return (
    <DramaWorkspaceLayout
      assistantID={assistantID}
      assistantTrigger={assistantTrigger}
      canvasAssistant={canvasMode === "canvas" && !!mainCanvasID}
      open={assistantOpen}
      onOpenChange={setAssistantOpen}
      mobile={isMobile}
      stageRef={content}
      scopeID={scopeID}
      locked={locked}
      stageActions={
        tab === "assets" &&
        assetView === "list" && (
          <div
            className={styles.workflowFooter}
            role="group"
            aria-label="制作流程"
          >
            <p className={styles.workflowHint}>
              角色和场景设定图会应用到整部剧集，请确认后再生成视频。
            </p>
            <div className={styles.workflowActions}>
              <Button
                size="sm"
                disabled={assetsLocked}
                variant="secondary"
                onClick={() => {
                  openScript();
                  selectTab("script");
                }}
              >
                回到剧本页
              </Button>
              <Button
                size="sm"
                disabled={assetsLocked}
                onClick={() => selectTab("episodes")}
              >
                生成分集视频
              </Button>
            </div>
          </div>
        )
      }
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
            </TooltipProvider>
          </SidebarContent>
        </Sidebar>
      }
      settings={
        stage !== "edit" && (
          <DramaSettings
            project={project.data}
            owner={{ actorId: actorID, scopeId: scopeID }}
            disabled={!canWrite || locked}
            refresh={() => project.mutate()}
          />
        )
      }
      projectToolbar={
        <>
          <h1 title={project.data.name}>{project.data.name}</h1>
          {studioInput?.needsFile && (
            <span role="status">本机文件未上传，请重新选择</span>
          )}
          {stage === "assets" && (
            <div className="flex min-w-0 items-center rounded-lg border p-0.5">
              <ToggleGroup
                type="single"
                value={assetView}
                aria-label="资产视图"
                size="sm"
                disabled={locked}
                onValueChange={(value) => {
                  if (value === "list" || value === "canvas") {
                    pendingCreation.current = undefined;
                    setAssetView(value);
                    const url = new URL(window.location.href);
                    url.searchParams.set("view", value);
                    window.history.replaceState(null, "", url);
                  }
                }}
              >
                <ToggleGroupItem value="list">
                  <LayoutGrid data-icon="inline-start" />
                  列表
                </ToggleGroupItem>
                <ToggleGroupItem value="canvas">
                  <Frame data-icon="inline-start" />
                  画布
                </ToggleGroupItem>
              </ToggleGroup>
              {mainCanvasID && (
                <OptionSelect
                  label="切换画布"
                  className="h-7 max-w-32 rounded-none border-0 border-l bg-transparent px-2 text-muted-foreground shadow-none dark:bg-transparent"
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
                    setNodeID(undefined);
                    setAutoFocusCanvasNodeID(undefined);
                    setCanvasMentions(undefined);
                    setCanvasSelection(undefined);
                    setAssetView("canvas");
                    setSessionID(undefined);
                    const url = new URL(window.location.href);
                    url.searchParams.set("view", "canvas");
                    url.searchParams.delete("node");
                    window.history.replaceState(null, "", url);
                  }}
                />
              )}
            </div>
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
            <div
              ref={setCollaborationSlot}
              className={styles.collaborationToolbar}
              data-stage-toolbar={canvasMode}
            />
          )}
        </>
      }
      assistantToolbar={
        <DramaAssistantToolbar
          projectID={projectID}
          actorID={actorID}
          scopeID={scopeID}
          sessionID={currentSessionID}
          title={conversationTitle || project.data.name}
          locked={locked}
          writable={canWrite}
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
                <p role="status" className="mb-2 text-sm">
                  {episodeTask
                    ? "整集分镜"
                    : methodTitle ||
                      (typeof method === "string"
                        ? (cardSkills.find((s) => s.builtin_name === method)
                            ?.name ?? method)
                        : (shotCardSkill?.name ?? "画布交付"))}{" "}
                </p>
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
                  <span className="truncate">
                    第 {segment.episode} 集 · {segment.start_ms / 1000}–
                    {segment.end_ms / 1000} 秒
                  </span>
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
                  <span className="truncate">{sheet.label} · 三视图</span>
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
                studioContext={
                  segment
                    ? { source_segment: segment }
                    : openedEpisode
                      ? { episode_id: openedEpisode }
                      : {}
                }
                onEpisodeProgress={refreshEpisodeProgress}
                onOpenEpisode={(id) => {
                  setOpenedEpisode(id);
                  openStage(
                    "episodes",
                    `/short-drama/${projectID}?${new URLSearchParams({ tab: "episodes", episode: id })}`,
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
                  !existingSession.isLoading &&
                  !existingSession.error
                }
                initialDraft={draft}
                onDraftChange={setDraft}
                onChooseProject={noProjectChange}
                onLock={setAgentLocked}
                onAccepted={(id) => {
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
      {canvasMode && mainCanvasID && (
        <>
          {canvasMode === "canvas" && (
            <AssetTree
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
            key={mainCanvasID + (nodeID ?? "")}
            projectID={projectID}
            canvasID={mainCanvasID}
            actorID={actorID}
            scopeID={scopeID}
            initialNodeID={
              canvasMode === "edit" ? nodeID : (autoFocusCanvasNodeID ?? nodeID)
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
              setAssistantOpen(true);
              requestPromptFocus((request) => request + 1);
            }}
          />
        </>
      )}
      <div hidden={stage !== "script"} className={styles.scriptWorkspace}>
        <Sidebar
          role="navigation"
          collapsible="none"
          hidden={!showDirectory}
          className={styles.directory}
          aria-label="剧本目录"
        >
          <SidebarHeader className="flex-row items-center justify-between">
            <h2 className="text-(length:--ui-text-prompt) leading-(--ui-leading-section) font-medium">
              目录
            </h2>
            <IconAction
              className="size-7"
              label="收起目录"
              icon={PanelRightOpen}
              onClick={() => setShowDirectory(false)}
            />
          </SidebarHeader>
          <SidebarContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={!previewSource}
                  disabled={locked}
                  onClick={openScript}
                >
                  <BookOpen />
                  <span>剧本</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
            {showDirectory && <SidebarMenu ref={setSourceDirectory} />}
          </SidebarContent>
        </Sidebar>
        <div ref={scriptViewport} className={styles.scriptViewport}>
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
            <header className={styles.documentHeading}>
              <h2>{previewSource || "剧本"}</h2>
              {!previewSource && result["剧本正文"] && (
                <p>本次生成 {Array.from(result["剧本正文"]).length} 字</p>
              )}
            </header>
            <Separator className="my-6" />
            <Tabs value="剧本正文">
              <div
                className="flex items-center justify-between"
                hidden={!!previewSource}
              >
                <TabsList variant="line" aria-label="剧本工作流">
                  <TabsTrigger value="剧本正文">剧本正文</TabsTrigger>
                </TabsList>
                {(!result["剧本正文"] || showScriptEditor) && (
                  <div ref={setScriptActions} />
                )}
              </div>
              <TabsContent value="剧本正文">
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
                        <Button onClick={() => void script.mutate()}>
                          重试
                        </Button>
                      }
                    />
                  ) : script.data ? (
                    <ScriptPanel
                      lockedEpisodes={episodes.filter((e) =>
                        outline.data?.locked_episode_ids?.includes(e.id),
                      )}
                      initialExcerpt={initialExcerpt}
                      active={stage === "script"}
                      projectID={projectID}
                      owner={owner}
                      head={script.data}
                      writable={canWrite}
                      generatedText={generated}
                      initialInput={
                        studioInput?.kind === "upload" ? studioInput : undefined
                      }
                      episodeReader={
                        canReadEpisodes && scriptVersion ? (
                          <ScriptEpisodeReader
                            lockedIDs={outline.data?.locked_episode_ids}
                            key={scriptVersion}
                            episodes={episodes}
                            owner={owner}
                            projectID={projectID}
                            version={scriptVersion}
                          />
                        ) : undefined
                      }
                      actionsTarget={scriptActions}
                      navigationLocked={locked}
                      sourceDirectory={sourceDirectory}
                      previewSource={previewSource}
                      onPreviewSource={(title) => {
                        setPreviewSource(title);
                        scriptViewport.current?.scrollTo({ top: 0 });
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
                    <ContentState state="loading" title="正在读取剧本" />
                  )}
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </div>
      </div>
      {stage === "episodes" && (
        <div className={styles.stagePage}>
          {scriptDenied || (script.error && !script.data) ? (
            <ContentState
              state="error"
              title="无法读取分集剧本"
              actions={
                <Button onClick={() => void script.mutate()}>重试</Button>
              }
            />
          ) : script.data && project.data.canvas_id ? (
            <EpisodeProduction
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
              onSelectEpisode={(id) => {
                setOpenedEpisode(id);
                window.history.replaceState(
                  null,
                  "",
                  `/short-drama/${projectID}?${new URLSearchParams({ tab: "episodes", episode: id })}`,
                );
              }}
              onOpenCanvas={(episode) => {
                setOpenedEpisode(episode);
                setNodeID(undefined);
                setAutoFocusCanvasNodeID(undefined);
                pickCanvas(undefined);
                setAssetView("canvas");
                openStage(
                  "assets",
                  `/short-drama/${projectID}?tab=assets&view=canvas&episode=${episode}`,
                );
              }}
              onOpenTimeline={(id, episode) => {
                setOpenedEpisode(episode);
                setNodeID(id);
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
                setAssetView("list");
                setAssetTab("character");
                selectTab("assets");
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
            <ContentState state="loading" title="正在读取分集剧本" />
          )}
        </div>
      )}
      <div
        hidden={tab !== "assets" || assetView !== "list"}
        className={styles.libraryPage}
      >
        <ProductionAssets
          actorID={actorID}
          scopeID={scopeID}
          canvasID={mainCanvasID ?? undefined}
          episodes={episodes}
          onCanvas={(id, request, targetCanvasID) => {
            if (targetCanvasID && targetCanvasID !== mainCanvasID) {
              pickCanvas(targetCanvasID);
            }
            pendingCreation.current = request;
            setNodeID(id);
            setAutoFocusCanvasNodeID(id);
            setAssetView("canvas");
            const url = new URL(window.location.href);
            url.searchParams.set("view", "canvas");
            if (id) url.searchParams.set("node", id);
            else url.searchParams.delete("node");
            window.history.replaceState(null, "", url);
          }}
          onGenerate={(prompt, intent) => {
            setProduct(undefined);
            if (intent) {
              const input = structuredClone(draft);
              input.document.content = [
                ...input.document.content.filter((p) => p.content?.length),
                {
                  type: "paragraph",
                  content: [{ type: "text", text: prompt }],
                },
              ];
              setDraft(input);
              setCanvasSelection(undefined);
              setNewConversation(true);
              setSessionID(undefined);
              setLinkedSession(undefined);
              setMethod(undefined);
              setSegment(undefined);
              setEpisodeTask(undefined);
              setExcerpt(undefined);
              setChooseSkill(false);
              setSheet(intent);
              setAssistantOpen(true);
              window.history.replaceState(null, "", tabURL(tab, false));
              return;
            }
            setDraft((current) => ({
              ...current,
              document: {
                ...current.document,
                content: [
                  ...current.document.content.filter((p) => p.content?.length),
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: prompt }],
                  },
                ],
              },
            }));
            setMethod(undefined);
            setSegment(undefined);
            setSheet(undefined);
            setEpisodeTask(undefined);
            setExcerpt(undefined);
            setChooseSkill(false);
            setAssistantOpen(true);
          }}
          active={tab === "assets" && assetView === "list"}
          tab={assetTab}
          onTabChange={setAssetTab}
          projectID={projectID}
          owner={owner}
          writable={canWrite && !agentLocked}
          onLock={setAssetsLocked}
        />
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
