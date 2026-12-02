"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import useSWR from "swr";
import { useRef, useState } from "react";
import { getProject } from "@/api/projects";
import { getScriptWorkspace } from "@/api/script";
import { useOptionalSession } from "@/components/auth/session";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import {
  StickyCategoryBar,
  scrollToCategoryStart,
} from "@/components/layout/sticky-category-bar";
import styles from "./project-workspace.module.css";
import { PageHeader } from "@/components/layout/page-header";
import { ContentState } from "@/components/layout/content-state";
import { canvasHref, requireProject } from "@/components/projects/project";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { RequestError } from "@/lib/request";
import { EpisodeProduction } from "./episode-production";
import { ScriptPanel } from "./script-panel";
import { ProductionAssets, type ProductionAssetTab } from "./production-assets";
import { VideoPanel } from "./video-panel";
import {
  restoreStudioInput,
  consumeStudioInput,
  rememberRedraw,
  type RedrawProgress,
} from "./studio-handoff";
import type { ScriptExcerpt } from "@/components/conversations/use-conversation";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { createStudioDraft } from "./studio-draft";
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

const stages = [
  ["script", "剧本"],
  ["create", "剧本创作"],
  ["episodes", "整集制作"],
  ["assets", "制作资产库"],
  ["video", "转绘与后期"],
] as const;
type Tab = (typeof stages)[number][0];

export function DramaProject(props: {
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
    <ProjectWorkspace
      key={`${owner}/${props.projectID}`}
      {...props}
      owner={owner}
      writable={space.selected.writable}
    />
  );
}

type ProjectProps = {
  initialEpisode?: string;
  initialExcerpt?: ScriptExcerpt;
  projectID: string;
  initialTab: Tab;
  initialSession?: string;
  initialVideo?: RedrawProgress;
  owner: string;
  writable: boolean;
};

function ProjectWorkspace({
  initialEpisode,
  initialExcerpt,
  projectID,
  initialTab,
  initialSession,
  owner,
  writable,
  initialVideo,
}: ProjectProps) {
  const stageGroup = useRef<HTMLDivElement>(null);
  const [studioInput] = useState(() => restoreStudioInput(owner, projectID));
  const [chooseSkill, setChooseSkill] = useState(
    studioInput?.kind === "create" && !!studioInput.chooseSkill,
  );
  const videoRefs = useRef<RedrawProgress>(initialVideo ?? {});
  function consume() {
    consumeStudioInput(owner, projectID);
  }
  function tabURL(next: Tab) {
    const query = new URLSearchParams({ tab: next });
    if (next === "episodes" && openedEpisode)
      query.set("episode", openedEpisode);
    if (next === "create" && sessionID) query.set("session", sessionID);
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
  const [assetTab, setAssetTab] = useState<ProductionAssetTab>("media");
  const [openedEpisode, setOpenedEpisode] = useState(initialEpisode);
  const [sessionID, setSessionID] = useState(
    initialTab === "video" ? undefined : initialSession,
  );
  const [linkedSession, setLinkedSession] = useState(initialSession);
  const [method, setMethod] = useState<string>();
  const [episodeTask, setEpisodeTask] = useState<{
    episode_id: string;
    continuity: string;
  }>();
  const [excerpt, setExcerpt] = useState<ScriptExcerpt>();
  const [generated, setGenerated] = useState("");
  const [scriptLocked, setScriptLocked] = useState(false);
  const [agentLocked, setAgentLocked] = useState(false);
  const [videoLocked, setVideoLocked] = useState(false);
  const [assetsLocked, setAssetsLocked] = useState(false);
  const [episodeLocked, setEpisodeLocked] = useState(false);
  const locked =
    scriptLocked || agentLocked || videoLocked || assetsLocked || episodeLocked;
  const project = useSWR(
    [owner, projectID, "short-drama-project"],
    async () => {
      const value = requireProject(await getProject({ pid: projectID }), true);
      if (
        value.id !== projectID ||
        value.is_delete ||
        value.status === "copying"
      )
        throw new RequestError("invalid_receipt");
      return value;
    },
  );
  const script = useSWR(
    (tab === "script" || tab === "episodes") && !accessDenied(project.error)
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
    scrollToCategoryStart(stageGroup.current);
    setTab(next);
    window.history.replaceState(null, "", url);
    // Programmatic handoffs also move keyboard focus out of the departing panel.
    requestAnimationFrame(() => {
      stageGroup.current
        ?.querySelector<HTMLButtonElement>(
          `[data-project-stage="${next}"][aria-selected="true"]`,
        )
        ?.focus({ preventScroll: true });
    });
  }
  function selectTab(next: Tab) {
    if (next !== "create") setChooseSkill(false);
    openStage(next);
  }
  function prepareCards(
    name: string,
    source: string,
    pin?: ScriptExcerpt,
    episode?: { episode_id: string; continuity: string },
  ) {
    const input = emptyPromptDraft();
    input.document.content = [
      {
        type: "paragraph",
        content: [{ type: "text", text: source }],
      },
    ];
    setDraft(input);
    setMethod(name);
    setExcerpt(pin);
    setEpisodeTask(episode);
    setSessionID(undefined);
    openStage("create", `/short-drama/${projectID}?tab=create`);
  }
  const scriptDenied = accessDenied(script.error);
  return (
    <div className={styles.workspace}>
      <div className={styles.projectHeader}>
        <PageHeader title={project.data.name} />
        <div className={styles.formActions}>
          <Button variant="ghost" asChild>
            <Link href="/short-drama">短剧首页</Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href={canvas}>打开短剧画布</Link>
          </Button>
        </div>
      </div>
      <Tabs
        ref={stageGroup}
        className={styles.stages}
        value={tab}
        onValueChange={(value) => {
          if (!locked) selectTab(value as Tab);
        }}
      >
        <StickyCategoryBar className={styles.navigation}>
          <OverflowNavigation label="短剧项目阶段">
            <TabsList aria-label="短剧项目阶段">
              {stages.map(([value, label]) => (
                <TabsTrigger
                  key={value}
                  data-project-stage={value}
                  value={value}
                  disabled={locked}
                >
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </OverflowNavigation>
        </StickyCategoryBar>
        <TabsContent value="script" forceMount hidden={tab !== "script"}>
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
              initialExcerpt={initialExcerpt}
              active={tab === "script"}
              projectID={projectID}
              owner={owner}
              head={script.data}
              writable={canWrite}
              generatedText={generated}
              initialInput={
                studioInput?.kind === "upload" ? studioInput : undefined
              }
              onOpenEpisodes={() => selectTab("episodes")}
              onPrepareCards={
                canWrite && project.data.canvas_id ? prepareCards : undefined
              }
              onConsumed={studioInput?.kind === "upload" ? consume : undefined}
              onChange={script.mutate}
              onLock={setScriptLocked}
            />
          ) : (
            <ContentState state="loading" title="正在读取剧本" />
          )}
        </TabsContent>
        <TabsContent value="episodes">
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
              owner={owner}
              projectID={projectID}
              canvasID={project.data.canvas_id}
              head={script.data}
              selectedEpisode={openedEpisode}
              onOpenSession={(id) => {
                setLinkedSession(id);
                setSessionID(id);
                setMethod(undefined);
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
              onOpenScript={() => selectTab("script")}
              onOpenAssets={() => {
                setAssetTab("character");
                selectTab("assets");
              }}
              onLock={setEpisodeLocked}
              writable={canWrite}
              onChange={script.mutate}
              onEpisode={(title, pin) =>
                prepareCards(
                  "drama-scene-shots",
                  "为《" + title + "》制作尚未完成的各场分镜。",
                  undefined,
                  pin,
                )
              }
              onPrepare={(title, source) =>
                prepareCards(
                  "drama-scene-shots",
                  "制作本场三镜：" + title,
                  source,
                )
              }
            />
          ) : (
            <ContentState state="loading" title="正在读取分集剧本" />
          )}
        </TabsContent>
        <TabsContent value="create">
          {referenceState ?? (
            <section className={styles.surface}>
              <h2 className={styles.heading}>剧本创作</h2>
              <p className="text-sm text-muted-foreground">
                {method
                  ? "核对选段、模型与预算后发送。"
                  : "写下创作想法，选择模型与预算。回复完成后可以带入剧本草稿审阅。"}
                {draft.references.some(
                  (reference) => reference.mediaKind === "video",
                ) && " 视频参考将读取带时间戳的采样画面，不包含完整音轨理解。"}
              </p>
              {method && (
                <p role="status" className="mb-2 text-sm">
                  {episodeTask
                    ? "整集分镜"
                    : method === "drama-scene-shots"
                      ? "一场三镜"
                      : "本场资产"}{" "}
                  · 结果写到本项目画布
                </p>
              )}
              <ConversationWorkspace
                initialSkillsOpen={chooseSkill && !sessionID && !method}
                requiredPackage={method}
                onOpenEpisode={(id) => {
                  setOpenedEpisode(id);
                  openStage(
                    "episodes",
                    `/short-drama/${projectID}?${new URLSearchParams({ tab: "episodes", episode: id })}`,
                  );
                }}
                scriptEpisode={episodeTask}
                scriptExcerpt={excerpt}
                embedded
                ownerKey={owner}
                projectID={projectID}
                sessionID={sessionID}
                canvasID={
                  linkedSession && sessionID === linkedSession
                    ? undefined
                    : (project.data.canvas_id ?? undefined)
                }
                enabled={canWrite}
                initialDraft={draft}
                onDraftChange={setDraft}
                onChooseProject={noProjectChange}
                onLock={setAgentLocked}
                onAccepted={(id) => {
                  setChooseSkill(false);
                  if (studioInput?.kind === "create") consume();
                  setSessionID(id);
                  window.history.replaceState(
                    null,
                    "",
                    `/short-drama/${projectID}?tab=create&session=${id}`,
                  );
                }}
                onUseReply={
                  canWrite
                    ? (text) => {
                        setGenerated(text);
                        selectTab("script");
                      }
                    : undefined
                }
              />
            </section>
          )}
        </TabsContent>
        <TabsContent value="assets" forceMount hidden={tab !== "assets"}>
          <ProductionAssets
            active={tab === "assets"}
            tab={assetTab}
            onTabChange={setAssetTab}
            projectID={projectID}
            owner={owner}
            writable={canWrite}
            canvas={canvas}
            onLock={setAssetsLocked}
          />
        </TabsContent>
        <TabsContent value="video" forceMount hidden={tab !== "video"}>
          {studioInput?.kind === "redraw" && referenceState ? (
            referenceState
          ) : (
            <VideoPanel
              active={tab === "video"}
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
        </TabsContent>
      </Tabs>
    </div>
  );
}

const noProjectChange = () => {};
function accessDenied(error: unknown) {
  return (
    error instanceof RequestError && [401, 403, 404].includes(error.status)
  );
}
