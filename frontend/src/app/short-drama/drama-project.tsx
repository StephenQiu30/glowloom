"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import useSWR from "swr";
import { useState } from "react";
import { getProject } from "@/api/projects";
import { getScriptWorkspace } from "@/api/script";
import { useOptionalSession } from "@/components/auth/session";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { PageHeader } from "@/components/layout/page-header";
import { ContentState } from "@/components/layout/content-state";
import { canvasHref, requireProject } from "@/components/projects/project";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { RequestError } from "@/lib/request";
import { ScriptPanel } from "./script-panel";
import { ProductionAssets } from "./production-assets";
import { VideoPanel } from "./video-panel";
import type { StudioInput } from "./studio-input";
import {
  restoreStudioInput,
  consumeStudioInput,
  rememberRedraw,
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

type Tab = "script" | "create" | "assets" | "video";

export function DramaProject(props: {
  initialExcerpt?: ScriptExcerpt;
  projectID: string;
  initialTab: Tab;
  initialSession?: string;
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
    <ProjectHandoff
      key={`${owner}/${props.projectID}`}
      {...props}
      owner={owner}
      writable={space.selected.writable}
    />
  );
}

type ProjectProps = {
  initialExcerpt?: ScriptExcerpt;
  projectID: string;
  initialTab: Tab;
  initialSession?: string;
  owner: string;
  writable: boolean;
};

function ProjectHandoff(props: ProjectProps) {
  const input = useSWR(
    [props.owner, props.projectID, "studio-handoff"],
    async () => ({
      value: await restoreStudioInput(props.owner, props.projectID),
    }),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateOnMount: true,
    },
  );
  if (input.error)
    return (
      <ContentState
        state="error"
        title="无法恢复此项目的短剧输入"
        actions={<Button onClick={() => void input.mutate()}>重新读取</Button>}
      />
    );
  if (!input.data || input.isLoading)
    return <ContentState state="loading" title="正在读取短剧输入" />;
  return <ProjectWorkspace {...props} studioInput={input.data.value} />;
}

function ProjectWorkspace({
  initialExcerpt,
  projectID,
  initialTab,
  initialSession,
  owner,
  writable,
  studioInput,
}: ProjectProps & { studioInput?: StudioInput }) {
  const [handoffError, setHandoffError] = useState("");
  function consume() {
    if (studioInput)
      void consumeStudioInput(owner, projectID).catch(() =>
        setHandoffError("操作已受理，本机原始输入尚未清除。"),
      );
  }
  const [tab, setTab] = useState(initialTab);
  const [sessionID, setSessionID] = useState(
    initialTab === "video" ? undefined : initialSession,
  );
  const [method, setMethod] = useState<string>();
  const [excerpt, setExcerpt] = useState<ScriptExcerpt>();
  const [generated, setGenerated] = useState("");
  const [scriptLocked, setScriptLocked] = useState(false);
  const [agentLocked, setAgentLocked] = useState(false);
  const [videoLocked, setVideoLocked] = useState(false);
  const [assetsLocked, setAssetsLocked] = useState(false);
  const locked = scriptLocked || agentLocked || videoLocked || assetsLocked;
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
    tab === "script" && !accessDenied(project.error)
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
  function selectTab(next: Tab) {
    setTab(next);
    const id = next === "create" ? sessionID : undefined;
    const query = new URLSearchParams({ tab: next });
    if (id) query.set("session", id);
    window.history.replaceState(null, "", `/short-drama/${projectID}?${query}`);
  }
  const scriptDenied = accessDenied(script.error);
  return (
    <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-5 pb-8">
      {handoffError && <p role="alert">{handoffError}</p>}
      <PageHeader title={project.data.name}>
        <Button variant="ghost" asChild>
          <Link href="/short-drama">短剧首页</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href={canvas}>打开短剧画布</Link>
        </Button>
      </PageHeader>
      <Tabs
        className="min-w-0"
        value={tab}
        onValueChange={(value) => {
          if (!locked) selectTab(value as Tab);
        }}
      >
        <TabsList variant="line" aria-label="短剧项目阶段">
          <TabsTrigger value="script" disabled={locked}>
            剧本
          </TabsTrigger>
          <TabsTrigger value="create" disabled={locked}>
            剧本创作
          </TabsTrigger>
          <TabsTrigger value="assets" disabled={locked}>
            制作资产库
          </TabsTrigger>
          <TabsTrigger value="video" disabled={locked}>
            转绘与后期
          </TabsTrigger>
        </TabsList>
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
              onPrepareCards={
                canWrite && project.data.canvas_id
                  ? (name, source, pin) => {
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
                      setSessionID(undefined);
                      setTab("create");
                      window.history.replaceState(
                        null,
                        "",
                        `/short-drama/${projectID}?tab=create`,
                      );
                    }
                  : undefined
              }
              onConsumed={studioInput?.kind === "upload" ? consume : undefined}
              onChange={script.mutate}
              onLock={setScriptLocked}
            />
          ) : (
            <ContentState state="loading" title="正在读取剧本" />
          )}
        </TabsContent>
        <TabsContent value="create">
          {referenceState ?? (
            <>
              <h2 className="mb-2 font-semibold">剧本创作</h2>
              <p className="mb-3 text-sm text-muted-foreground">
                {method
                  ? "核对选段、模型与预算后发送。"
                  : "写下创作想法，选择模型与预算。回复完成后可以带入剧本草稿审阅。"}
                {draft.references.some(
                  (reference) => reference.mediaKind === "video",
                ) && " 视频参考将读取带时间戳的采样画面，不包含完整音轨理解。"}
              </p>
              {method && (
                <p role="status" className="mb-2 text-sm">
                  {method === "drama-scene-shots" ? "一场三镜" : "本场资产"} ·
                  结果写到本项目画布
                </p>
              )}
              <ConversationWorkspace
                requiredPackage={method}
                scriptExcerpt={excerpt}
                embedded
                ownerKey={owner}
                projectID={projectID}
                sessionID={sessionID}
                canvasID={
                  initialSession && sessionID === initialSession
                    ? undefined
                    : (project.data.canvas_id ?? undefined)
                }
                enabled={canWrite}
                initialDraft={draft}
                onDraftChange={setDraft}
                onChooseProject={noProjectChange}
                onLock={setAgentLocked}
                onAccepted={(id) => {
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
            </>
          )}
        </TabsContent>
        <TabsContent value="assets">
          <ProductionAssets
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
                studioInput?.kind === "redraw" ? studioInput : undefined
              }
              styleAssets={referenceCopy.assets?.filter(
                (asset) => asset.kind === "image",
              )}
              onProgress={
                studioInput?.kind === "redraw"
                  ? (progress) =>
                      rememberRedraw(owner, projectID, progress).catch(() =>
                        setHandoffError("转绘进度尚未保存到本机。"),
                      )
                  : undefined
              }
              onConsumed={studioInput?.kind === "redraw" ? consume : undefined}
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
