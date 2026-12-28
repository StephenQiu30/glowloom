"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConversationProvider } from "@/components/conversations/conversation-context";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ConversationWorkspace } from "@/components/conversations/conversation-workspace";
import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";

export function PromptSkillDialog({
  ownerKey,
  projectID,
  canvasID,
  kind,
  source,
  writable,
  onClose,
  onApply,
}: {
  ownerKey: string;
  projectID: string;
  canvasID?: string;
  kind: "image" | "video";
  source: PromptDraft;
  writable: boolean;
  onClose: () => void;
  onApply: (draft: PromptDraft) => void;
}) {
  const [error, setError] = useState("");
  const [sessionID, setSessionID] = useState<string>();
  const media = kind === "image" ? "图片" : "视频";
  const [request] = useState<PromptDraft>(() => ({
    ...emptyPromptDraft(),
    references: source.references,
    labelState: source.labelState,
    document: {
      type: "doc",
      content: [
        ...source.document.content.filter((p) => p.content?.length),
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: `请根据我的创作要求，为当前${media}创作写一段可直接生成的提示词，只返回提示词正文。`,
            },
          ],
        },
      ],
    },
  }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="flex h-[min(85dvh,46rem)] flex-col sm:max-w-2xl"
        onOpenAutoFocus={(event) => event.preventDefault()}
        data-canvas-shortcuts-ignore
      >
        <DialogTitle>{media}创作技能</DialogTitle>
        <DialogDescription>
          选择技能并补充要求，可将回复用作提示词。
        </DialogDescription>
        {error && (
          <FeedbackToast message={error} onDismiss={() => setError("")} />
        )}
        <div className="flex min-h-0 flex-1 flex-col">
          <ConversationProvider>
            <ConversationWorkspace
              ownerKey={ownerKey}
              projectID={projectID}
              canvasID={canvasID}
              enabled
              writable={writable}
              generationKind={kind}
              initialSkillsOpen={!sessionID}
              initialDraft={request}
              panel
              compactEntry
              panelEmptyMessage={null}
              sessionID={sessionID}
              onAccepted={setSessionID}
              onChooseProject={() => {}}
              useReplyLabel={`采用为${media}提示词`}
              onUseReply={(text) => {
                if (!text.trim() || !writable) return;
                // Keep reference mentions, node parameters and their stable binding identities.
                const mentions = source.document.content.flatMap(
                  (p) => p.content?.filter((n) => n.type === "reference") ?? [],
                );
                try {
                  onApply({
                    ...source,
                    document: {
                      type: "doc",
                      content: [
                        ...text
                          .trim()
                          .split(/\r?\n/)
                          .map((line) => ({
                            type: "paragraph" as const,
                            ...(line
                              ? {
                                  content: [
                                    { type: "text" as const, text: line },
                                  ],
                                }
                              : {}),
                          })),
                        ...(mentions.length
                          ? [{ type: "paragraph" as const, content: mentions }]
                          : []),
                      ],
                    },
                  });
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "提示词未能写入当前草稿。",
                  );
                }
              }}
            />
          </ConversationProvider>
        </div>
      </DialogContent>
    </Dialog>
  );
}
