"use client";
import { Typeset } from "@/components/ui/typeset";
import { FeedbackNotice } from "@/components/feedback/feedback-notice";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useCallback, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { FolderOpen, History, SquarePen } from "lucide-react";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyContent,
} from "@/components/ui/empty";
import { Button } from "@/components/ui/button";
import { ProjectPicker } from "@/components/projects/project-picker";
import { isProjectID } from "@/components/projects/project";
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
import {
  validatePromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import { ConversationSearchTools, noFilter } from "./conversation-filter";
import { useDirectHistory } from "./use-direct-history";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import {
  ConversationDirectComposer,
  type DirectReuse,
  type DirectReferenceTarget,
} from "./conversation-direct-composer";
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
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            {error ||
              (space.pending
                ? "正在核对原会话空间"
                : target
                  ? "此对话保存在发起创作的空间。"
                  : "当前无法访问会话所属空间。")}
          </EmptyTitle>
        </EmptyHeader>
        {target && (
          <EmptyContent>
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
          </EmptyContent>
        )}
      </Empty>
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
  return (
    <ConversationEntry
      key={`${session?.actor.id}/${space.selected?.id}/${props.projectID}/${props.sessionID}`}
      {...props}
    />
  );
}

// The first receipt changes only the URL. A router.replace here would tear
// down the live controller, then re-read an older snapshot on a slow route.
// New, back and forward navigations must still start an independent view.
function ConversationEntry({ projectID, sessionID }: PageProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [entry, setEntry] = useState<{
    pathname: string;
    version: number;
    accepted?: string;
  }>({ pathname, version: 0 });
  const segment = pathname.match(/^\/conversations\/([^/]+)\/?$/)?.[1];
  const current = sessionID ?? (isProjectID(segment) ? segment : undefined);
  const retained = !!current && current === entry.accepted;
  if (pathname !== entry.pathname) {
    setEntry(
      retained
        ? { ...entry, pathname }
        : { pathname, version: entry.version + 1 },
    );
  }
  function accept(id: string) {
    if (current || !isProjectID(id) || window.location.pathname !== pathname)
      return;
    const href = projectID
      ? `/conversations/${id}?projectId=${projectID}`
      : `/conversations/${id}`;
    try {
      window.history.replaceState(null, "", href);
      setEntry((old) => ({ ...old, accepted: id }));
    } catch {
      router.replace(href);
    }
  }
  return (
    <ScopedConversationPage
      key={entry.version}
      projectID={projectID}
      sessionID={current}
      retained={retained}
      onAccepted={accept}
    />
  );
}

function ScopedConversationPage({
  projectID,
  sessionID,
  retained,
  onAccepted,
}: {
  projectID?: string;
  sessionID?: string;
  retained: boolean;
  onAccepted: (id: string) => void;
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
  const [directTarget, setDirectTarget] =
    useState<DirectReferenceTarget | null>(null);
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
  const [filter, setFilter] = useState(noFilter);
  const scopeKey = `${owner}/${sessionID ?? "new"}`;
  const direct = useDirectHistory(selectedID, sessionID, (id) =>
    router.replace(
      projectID
        ? `/conversations/${id}?projectId=${projectID}`
        : `/conversations/${id}`,
    ),
  );
  const type =
    selection.key === scopeKey
      ? selection.type
      : (direct.resumed?.type ?? "agent");
  const [replacement, setReplacement] = useState<DirectReuse | null>(null);
  const [reuse, setReuse] = useState<(DirectReuse & { key: string }) | null>(
    null,
  );
  const busy =
    agentLocked ||
    directLocked ||
    switching ||
    direct.saving ||
    !!direct.failed;
  const modeKey = `${scopeKey}/${projectID ?? "independent"}/${type}`;
  function prepare() {
    if (!session) login();
    else if (scope.error) void scope.mutate();
  }
  function editOperation(request: DirectReuse) {
    if (
      busy ||
      !writable ||
      request.task.project_id !== selectedID ||
      !request.task.requested_by_me
    )
      return;
    try {
      validatePromptDraft(request.task.editor_draft);
    } catch {
      setSwitchError("原任务缺少完整设置，无法复用。");
      return;
    }
    const key = `${scopeKey}/${projectID ?? "independent"}/${request.type}`;
    if (draftIDs.has(key) || direct.resumed?.type === request.type)
      setReplacement(request);
    else void changeType(request.type, request);
  }
  async function changeType(next: CreationType, request?: DirectReuse) {
    if ((!request && next === type) || busy || switchFlight.current) return;
    switchFlight.current = true;
    setSwitching(true);
    setSwitchError("");
    try {
      if (guard.current && !(await guard.current())) {
        setSwitchError("当前草稿尚未确认保存，请处理保存或未决生成后再切换。");
        return;
      }
      if (request) {
        const key = `${scopeKey}/${projectID ?? "independent"}/${next}`;
        setDraftIDs((current) => {
          const updated = new Map(current);
          updated.delete(key);
          return updated;
        });
        setReuse({ ...request, key: crypto.randomUUID() });
      } else setReuse(null);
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
      disabled={busy}
      onChange={(next) => void changeType(next)}
    />
  );
  return (
    <div
      data-conversation-page
      className="flex h-full min-h-[22rem] min-w-0 flex-col"
    >
      {sessionID && (
        <Typeset as="h1" className="sr-only">
          对话
        </Typeset>
      )}
      <PageToolbar portal>
        <Toolbar
          data-conversation-navigation
          density="navigation"
          aria-label="对话操作"
          role="group"
        >
          <ToolbarGroup separated>
            {sessionID && (
              <ConversationSearchTools value={filter} onChange={setFilter} />
            )}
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
      {direct.failed && space.selected && (
        <div className="mx-auto flex flex-wrap items-center gap-2">
          <FeedbackNotice
            inline
            message="生成已受理，对话记录尚未同步"
            action={{
              label: "重试同步",
              onClick: () => {
                if (direct.failed) void direct.link(direct.failed);
              },
            }}
          />
          <Button asChild size="sm" variant="link">
            <Link
              href={generationWorkspaceHref({
                projectID: selectedID,
                scopeID: space.selected.id,
                ...direct.failed,
              })}
            >
              查看原任务
            </Link>
          </Button>
        </div>
      )}
      <AlertDialog
        open={!!replacement}
        onOpenChange={(open) => {
          if (!open) setReplacement(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>替换生成草稿？</AlertDialogTitle>
            <AlertDialogDescription>
              原任务的提示词、参考和参数将替换这个模式的当前输入。生成前需要重新确认费用。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留草稿</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (replacement) void changeType(replacement.type, replacement);
              }}
            >
              替换草稿
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ConversationWorkspace
        filter={filter}
        onClearFilter={() => setFilter(noFilter)}
        directReferenceTarget={busy ? null : directTarget}
        historyRevision={direct.revision}
        onDirectSettled={direct.onSettled}
        onEditOperation={writable && !busy ? editOperation : undefined}
        key={`${owner}/${selectedID}/${retained ? "new" : (sessionID ?? "new")}`}
        ownerKey={owner}
        projectID={selectedID}
        sessionID={retained ? undefined : sessionID}
        retainedSessionID={retained ? sessionID : undefined}
        enabled={!!session && !!selectedID}
        preparingScope={space.pending || scope.isLoading}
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
                  key={`${modeKey}/${writable && selectedProject ? "project" : "prepare"}/${reuse?.key ?? "default"}`}
                  type={type}
                  contextKey={modeKey}
                  project={writable ? (selectedProject ?? null) : null}
                  draft={drafts.get(modeKey)}
                  draftID={
                    draftIDs.get(modeKey) ??
                    (!reuse && direct.resumed?.type === type
                      ? direct.resumed.draftID
                      : undefined)
                  }
                  reuse={reuse ?? undefined}
                  settledOperations={direct.settled}
                  onChange={(draft) => {
                    setDrafts((current) =>
                      new Map(current).set(modeKey, draft),
                    );
                  }}
                  onApplyExampleReady={onApplyExampleReady}
                  onReferenceTarget={setDirectTarget}
                  onDraftReady={(id) => {
                    setDraftIDs((current) =>
                      current.get(modeKey) === id
                        ? current
                        : new Map(current).set(modeKey, id),
                    );
                  }}
                  onOperationReady={(operationID, draftID) => {
                    if (!selectedProject || !space.selected) return;
                    void direct.link({ operationID, draftID, type });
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
        onAccepted={onAccepted}
      />
    </div>
  );
}
