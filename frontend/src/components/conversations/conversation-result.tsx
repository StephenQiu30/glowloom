"use client";
import { NearViewport } from "@/components/media/near-viewport";
import { Skeleton } from "@/components/ui/skeleton";
import dynamic from "next/dynamic";
import type { PromptDraft } from "@/components/generation/prompt-document";
import { validatePromptDraft } from "@/components/generation/prompt-document";
const TaskDetail = dynamic(
  () => import("@/components/generation/task-detail").then((m) => m.TaskDetail),
  {
    loading: () => (
      <p role="status" className="text-sm text-muted-foreground">
        正在读取原任务…
      </p>
    ),
  },
);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function ConversationResults({
  projectID,
  messages = [],
  operationID,
  operationIDs = [],
  onAdopt,
  onReuse,
}: {
  projectID: string;
  messages?: API.PublicMessage[];
  operationID?: string;
  operationIDs?: string[];
  onAdopt?: (id: string, kind: string) => Promise<void> | void;
  onReuse?: (draft: PromptDraft) => void;
}) {
  const ids = [
    ...new Set([
      ...messages.filter((p) => p.kind === "operation").map((p) => p.content),
      ...(operationID ? [operationID] : []),
      ...operationIDs,
    ]),
  ].filter((id) => uuid.test(id));
  return (
    <>
      {ids.map((id) => (
        <NearViewport
          key={projectID + "/" + id}
          placeholder={
            <Skeleton className="h-36 w-full max-w-sm" aria-label="生成结果" />
          }
        >
          <TaskDetail
            id={id}
            presentation="asset"
            resultActions
            projectID={projectID}
            {...(onAdopt ? { onAdopt } : {})}
            onReuse={
              onReuse
                ? (task) => {
                    if (!task.editor_draft) return;
                    try {
                      validatePromptDraft(task.editor_draft);
                      onReuse(task.editor_draft);
                    } catch {
                      /* Historical malformed drafts never replace current input. */
                    }
                  }
                : undefined
            }
          />
        </NearViewport>
      ))}
    </>
  );
}
