"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, FolderOpen } from "lucide-react";
import { useOptionalSession } from "@/components/auth/session";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import type { ComposerSession } from "@/components/generation/composer-session";
import { CreationTypeSelect } from "@/components/generation/creation-type-select";
import {
  creationCapability,
  executableCreationType,
  generationWorkspaceHref,
  type CreationType,
} from "@/components/generation/creation-types";
import { validatePromptDraft } from "@/components/generation/prompt-document";
import { RichGeneration } from "@/components/generation/rich-generation";
import { TaskDetail } from "@/components/generation/task-detail";
import { GenerationLoader } from "@/components/ui/assistant-ui/elements/loading-state";
import { ErrorState } from "@/components/ui/assistant-ui/elements/error-state";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Button } from "@/components/ui/button";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { readErrorMessage } from "@/lib/read-error";
import { captureRequestContext } from "@/lib/request";
import { recordOperation } from "./use-direct-history";
import { useConversationContext } from "./conversation-context";
import { useConversationScope } from "./use-conversation-scope";

export type GenerationWorkspaceEntry = {
  operationID: string;
  draftID: string;
  type: Exclude<CreationType, "agent">;
};

export function GenerationWorkspace({
  projectID,
  scopeID,
  writable,
  entry,
}: {
  projectID: string;
  scopeID: string;
  writable: boolean;
  entry: GenerationWorkspaceEntry;
}) {
  const session = useOptionalSession();
  const router = useRouter();
  const project = useConversationScope(projectID);
  const memory = useConversationContext();
  const recovery = useRef<AbortController | null>(null);
  useEffect(() => () => recovery.current?.abort(), []);
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const [type, setType] = useState(entry.type);
  const [drafts, setDrafts] = useState(
    () => new Map([[entry.type, entry.draftID]]),
  );
  const [operations, setOperations] = useState([entry]);
  const [settledOperations, setSettledOperations] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const onSettled = useCallback((operationID: string) => {
    setSettledOperations((current) =>
      current.has(operationID) ? current : new Set([...current, operationID]),
    );
  }, []);
  const [editor, setEditor] = useState<ComposerSession | null>(null);
  const [locked, setLocked] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");

  async function changeType(next: CreationType) {
    if (next === type || locked || switching) return;
    setSwitching(true);
    setError("");
    try {
      if (guard.current && !(await guard.current())) {
        setError("草稿正在保存，请稍后切换。");
        return;
      }
      if (executableCreationType(next)) setType(next);
      else {
        // Old deep links stay read-only until the owner explicitly continues in Agent mode.
        if (!writable || !session || !project.data) return;
        const controller = new AbortController();
        recovery.current = controller;
        const { signal, isCurrent } = captureRequestContext(controller.signal);
        let sid: string | undefined;
        for (const item of operations) {
          const attached = await recordOperation(
            projectID,
            sid,
            item.operationID,
            signal,
          );
          if (controller.signal.aborted || !isCurrent()) return;
          sid = attached.id;
        }
        if (sid) {
          memory?.changed();
          router.push(
            `/conversations/${sid}?projectId=${projectID}&sourceScope=${scopeID}`,
          );
        }
      }
    } catch (cause) {
      setError(readErrorMessage(cause));
    } finally {
      setSwitching(false);
    }
  }

  function accept(operationID: string, draftID: string) {
    const next = { operationID, draftID, type };
    setOperations((current) =>
      current.some((item) => item.operationID === operationID)
        ? current
        : [...current, next],
    );
    if (entry.operationID !== operationID) {
      router.replace(generationWorkspaceHref({ projectID, scopeID, ...next }), {
        scroll: false,
      });
    }
  }

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col"
      data-generation-workspace
    >
      <PageActionToolbar local label="创作操作">
        <Button asChild variant="ghost" size="sm">
          <Link href={type === "video" ? "/?mode=video" : "/"}>
            <ArrowLeft data-icon="inline-start" />
            返回创作
          </Link>
        </Button>
        <Button asChild variant="ghost" size="sm">
          <Link href="/assets?view=history">
            <FolderOpen data-icon="inline-start" />
            生成历史
          </Link>
        </Button>
      </PageActionToolbar>

      <MessageScrollerProvider autoScroll defaultScrollPosition="end">
        <MessageScroller className="flex-1">
          <MessageScrollerViewport
            aria-label="生成对话"
            className="px-2 sm:px-4"
          >
            <MessageScrollerContent className="mx-auto w-full max-w-(--conversation-column) gap-7 py-5">
              {project.data &&
                operations.map((operation) => (
                  <MessageScrollerItem
                    key={operation.operationID}
                    messageId={operation.operationID}
                    scrollAnchor
                  >
                    <TaskDetail
                      id={operation.operationID}
                      projectID={projectID}
                      presentation="workspace"
                      onSettled={onSettled}
                      resultActions
                      onReuse={
                        writable &&
                        editor &&
                        !locked &&
                        !switching &&
                        operation.type === type
                          ? (task) => {
                              try {
                                const draft = task.editor_draft;
                                validatePromptDraft(draft);
                                if (editor.adoptDraft(draft)) {
                                  setError("");
                                  editor.editor.commands.focus("end");
                                  return;
                                }
                              } catch (cause) {
                                setError(readErrorMessage(cause));
                                return;
                              }
                              setError("此任务的生成设置暂时无法复用。");
                            }
                          : undefined
                      }
                    />
                  </MessageScrollerItem>
                ))}
              {session &&
                !project.data &&
                (project.error ? (
                  <ErrorState
                    title="无法打开创作"
                    detail={readErrorMessage(project.error)}
                    retrying={project.isValidating}
                    onRetry={() => void project.mutate()}
                  />
                ) : (
                  <GenerationLoader
                    role="status"
                    label="正在打开创作"
                    tick={0}
                  />
                ))}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton className="pointer-coarse:size-11" />
        </MessageScroller>
      </MessageScrollerProvider>

      {error && <FeedbackToast message={error} />}
      {writable && project.data && (
        <div className="mx-auto w-full max-w-[calc(var(--conversation-column)+1rem)] shrink-0 px-2 pt-2 pb-3 sm:max-w-[calc(var(--conversation-column)+2rem)] sm:px-4">
          <RichGeneration
            key={type}
            projectID={projectID}
            draftID={drafts.get(type)}
            seed={{
              project: project.data,
              capability: creationCapability(type),
              creationType: type,
              prompt: "",
            }}
            presentation="conversation"
            onDraftReady={(draftID) => {
              setDrafts((current) =>
                current.get(type) === draftID
                  ? current
                  : new Map(current).set(type, draftID),
              );
            }}
            onOperationReady={accept}
            settledOperations={settledOperations}
            onComposerSession={setEditor}
            onLock={setLocked}
            onCloseGuard={(next) => {
              guard.current = next;
            }}
            headerActions={
              <CreationTypeSelect
                value={type}
                disabled={locked || switching}
                onChange={(next) => void changeType(next)}
              />
            }
          />
        </div>
      )}
    </div>
  );
}
