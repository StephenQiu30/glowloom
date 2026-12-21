"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { FolderOpen, History, SquarePen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProjectPicker } from "@/components/projects/project-picker";
import {
  Dialog,
  DialogTrigger,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/components/ui/dialog";

import { PageToolbar } from "@/components/layout/page-toolbar";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { useOptionalSession } from "@/components/auth/session";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { useSpace } from "@/components/spaces/space-context";
import { readErrorMessage } from "@/lib/read-error";
import { CreationTypeSelect } from "@/components/generation/creation-type-select";
import {
  generationWorkspaceHref,
  type CreationType,
} from "@/components/generation/creation-types";
import type { PromptDraft } from "@/components/generation/prompt-document";
import { ConversationDirectComposer } from "./conversation-direct-composer";
import { useConversationScope } from "./use-conversation-scope";
import { ConversationWorkspace } from "./conversation-workspace";
import {
  GenerationWorkspace,
  type GenerationWorkspaceEntry,
} from "./generation-workspace";

type PageProps = {
  projectID?: string;
  sessionID?: string;
  sourceScope?: string;
  generation?: GenerationWorkspaceEntry;
};
export function ConversationPage(props: PageProps) {
  const space = useSpace();
  const session = useOptionalSession();
  const [error, setError] = useState("");
  if (props.sourceScope && space.selected?.id !== props.sourceScope) {
    const target = space.spaces.find((s) => s.id === props.sourceScope);
    return (
      <div className="m-auto grid justify-items-center gap-3">
        <p>
          {error ||
            (space.pending
              ? "正在核对原会话空间"
              : target
                ? "此对话保存在发起创作的空间。"
                : "当前无法访问会话所属空间。")}
        </p>
        {target && (
          <Button
            disabled={space.pending}
            onClick={() =>
              void space
                .select(target.id)
                .catch((e) => setError(readErrorMessage(e)))
            }
          >
            进入发起空间
          </Button>
        )}
      </div>
    );
  }
  if (props.generation && props.projectID && space.selected) {
    return (
      <GenerationWorkspace
        key={`${session?.actor.id}/${space.selected.id}/${props.projectID}`}
        projectID={props.projectID}
        scopeID={space.selected.id}
        writable={space.selected.writable}
        entry={props.generation}
      />
    );
  }
  return <ScopedConversationPage {...props} />;
}
function ScopedConversationPage({
  projectID,
  sessionID,
}: {
  projectID?: string;
  sessionID?: string;
}) {
  const session = useOptionalSession(),
    space = useSpace(),
    login = useLoginDialog(),
    router = useRouter();
  const owner = `${session?.actor.id ?? "guest"}/${space.selected?.id ?? "none"}`;
  const [selection, setSelection] = useState<{
    key: string;
    type: CreationType;
  }>({
    key: "",
    type: "agent",
  });
  const [agentLocked, setAgentLocked] = useState(false);
  const [directLocked, setDirectLocked] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const [applyExample, setApplyExample] = useState<
    ((prompt: string) => void) | null
  >(null);
  const onApplyExampleReady = useCallback(
    (apply: ((prompt: string) => void) | null) => {
      setApplyExample(() => apply);
    },
    [],
  );
  const switchFlight = useRef(false);
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const [drafts, setDrafts] = useState(() => new Map<string, PromptDraft>());
  const [draftIDs, setDraftIDs] = useState(() => new Map<string, string>());
  const scope = useConversationScope(projectID);
  const selectedProject = scope.data;
  const selectedID = selectedProject?.id ?? "";
  const writable = !!session && !!space.selected?.writable;
  const [historyOpen, setHistoryOpen] = useState(false);
  const scopeKey = `${owner}/${sessionID ?? "new"}`;
  const type = selection.key === scopeKey ? selection.type : "agent";
  const modeKey = `${scopeKey}/${projectID ?? "independent"}/${type}`;
  function prepare() {
    if (!session) login();
    else if (scope.error) void scope.mutate();
  }
  async function changeType(next: CreationType) {
    if (next === type || agentLocked || directLocked || switchFlight.current)
      return;
    switchFlight.current = true;
    setSwitching(true);
    setSwitchError("");
    try {
      if (guard.current && !(await guard.current())) {
        setSwitchError("当前草稿尚未确认保存，请处理保存或未决生成后再切换。");
        return;
      }
      setSelection({ key: scopeKey, type: next });
    } catch {
      setSwitchError("草稿保存尚未确认，当前输入已保留，请重试。");
    } finally {
      switchFlight.current = false;
      setSwitching(false);
    }
  }
  const typeControl = (
    <CreationTypeSelect
      value={type}
      disabled={agentLocked || directLocked || switching}
      onChange={(next) => void changeType(next)}
    />
  );
  return (
    <div
      data-conversation-page
      className="flex h-full min-h-[22rem] min-w-0 flex-col"
    >
      {sessionID && <h1 className="sr-only">对话</h1>}
      <PageToolbar portal>
        <Toolbar density="navigation" aria-label="对话操作" role="group">
          <ToolbarGroup separated>
            {sessionID && (
              <Button
                asChild
                variant="ghost"
                size="icon"
                data-size="toolbar-icon"
              >
                <Link
                  aria-label="新建对话"
                  title="新建对话"
                  href={
                    projectID
                      ? `/conversations?projectId=${projectID}`
                      : "/conversations"
                  }
                >
                  <SquarePen aria-hidden="true" />
                </Link>
              </Button>
            )}
            {session && !sessionID && (
              <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
                <DialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    data-size="toolbar-icon"
                    aria-label="查看项目对话"
                    title="查看项目对话"
                  >
                    <History aria-hidden="true" />
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogTitle>项目对话</DialogTitle>
                  <DialogDescription>选择项目查看已有对话。</DialogDescription>
                  <ProjectPicker
                    value={projectID ? (selectedProject ?? null) : null}
                    onChange={(next) => {
                      setHistoryOpen(false);
                      router.push(`/conversations?projectId=${next.id}`);
                    }}
                  />
                </DialogContent>
              </Dialog>
            )}
            {session && (
              <Button
                asChild
                variant="ghost"
                size="icon"
                data-size="toolbar-icon"
              >
                <Link
                  href="/assets?view=reference"
                  aria-label="资产库"
                  title="资产库"
                >
                  <FolderOpen aria-hidden="true" />
                </Link>
              </Button>
            )}
          </ToolbarGroup>
        </Toolbar>
      </PageToolbar>
      {scope.error && (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 text-sm"
        >
          {readErrorMessage(scope.error)}
          <Button variant="ghost" size="sm" onClick={() => void scope.mutate()}>
            重试
          </Button>
        </div>
      )}
      {switchError && <FeedbackToast message={switchError} />}
      <ConversationWorkspace
        key={`${owner}/${selectedID}/${sessionID ?? "new"}`}
        ownerKey={owner}
        projectID={selectedID}
        sessionID={sessionID}
        enabled={!!session && !!selectedID}
        writable={writable || !session}
        independent={!projectID}
        headerActions={typeControl}
        onLock={setAgentLocked}
        creationType={type}
        onApplyDirectExample={
          directLocked || switching ? undefined : (applyExample ?? undefined)
        }
        alternateComposer={
          type === "agent"
            ? undefined
            : (projectSetting, settingsTriggerId) => (
                <ConversationDirectComposer
                  key={`${modeKey}/${writable && selectedProject ? "project" : "prepare"}`}
                  type={type}
                  contextKey={modeKey}
                  project={writable ? (selectedProject ?? null) : null}
                  draft={drafts.get(modeKey)}
                  draftID={draftIDs.get(modeKey)}
                  onChange={(draft) => {
                    setDrafts((current) =>
                      new Map(current).set(modeKey, draft),
                    );
                  }}
                  onApplyExampleReady={onApplyExampleReady}
                  onDraftReady={(id) => {
                    setDraftIDs((current) =>
                      current.get(modeKey) === id
                        ? current
                        : new Map(current).set(modeKey, id),
                    );
                  }}
                  onOperationReady={(operationID, draftID) => {
                    if (!selectedProject || !space.selected) return;
                    const href = generationWorkspaceHref({
                      projectID: selectedProject.id,
                      scopeID: space.selected.id,
                      operationID,
                      draftID,
                      type,
                    });
                    if (sessionID) router.push(href);
                    else router.replace(href);
                  }}
                  onLock={setDirectLocked}
                  onCloseGuard={(next) => {
                    guard.current = next;
                  }}
                  onChooseProject={prepare}
                  typeControl={typeControl}
                  projectSetting={projectSetting}
                  settingsTriggerId={settingsTriggerId}
                />
              )
        }
        onChooseProject={prepare}
        onAccepted={(id) => {
          if (!sessionID)
            router.replace(
              projectID
                ? `/conversations/${id}?projectId=${projectID}`
                : `/conversations/${id}`,
            );
        }}
      />
    </div>
  );
}
