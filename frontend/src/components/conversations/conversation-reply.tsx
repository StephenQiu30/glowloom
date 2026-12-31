"use client";

import { Typeset } from "@/components/ui/typeset";
import { memo, useMemo, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MessageActions } from "@/components/ui/assistant-ui/elements/message-actions";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { StudioReply } from "./studio-reply";
import { ChatPanelAssistantMessage } from "@/components/ui/assistant-ui/elements/chat-panel";
import { ReplyCitations } from "@/components/ui/assistant-ui/elements/markdown-text";
import { markdownQuote } from "@/lib/markdown";
import { readableReply, unverifiedStudioQuote } from "./studio-ui";
import { readScreenplay } from "./screenplay-reply";
import { readStoryboardTable, storyboardBlocks } from "./storyboard-table";
import type { AskAboutShot } from "./storyboard-view";
import { quotedShotLabel } from "./shot-quote";

export const ReplyQuote = memo(function ReplyQuote({
  text,
  shot,
  round,
}: {
  text: string;
  shot?: API.StoryboardQuote | null;
  round?: string;
}) {
  if (shot !== undefined) {
    const label = shot && quotedShotLabel(text, shot);
    if (!shot || !label) return "原分镜已变化，请重新选择";
    return [label, round, "版本 " + shot.version.slice(0, 8)]
      .filter(Boolean)
      .join(" · ");
  }
  const value = readableReply(text);
  const script = readScreenplay(value);
  if (script) {
    const scenes =
      script.scenes.length === 1
        ? script.scenes[0].name
        : script.scenes.length + " 场";
    return `${script.title} · ${scenes}`;
  }
  if (value.includes("|") && /镜号|镜头|分镜/u.test(value)) {
    const boards = storyboardBlocks(value);
    const total = boards.reduce((sum, board) => sum + board.shots.length, 0);
    if (boards.length > 1) return `分镜 · ${boards.length} 组 · ${total} 镜`;
    if (total) return `分镜 · ${total} 镜`;
  } else if (!value.includes("|")) {
    const board = readStoryboardTable(value);
    if (board) return `分镜 · ${board.shots.length} 镜`;
  }
  return markdownQuote(value);
});

type Actions = {
  onQuote?: (trigger: HTMLButtonElement) => void;
  onAskShot?: AskAboutShot;
  onUseReply?: (text: string) => void;
  useReplyLabel: string;
  onDraftProjectMemory?: (text: string) => void;
  custom?: (text: string) => ReactNode;
  retry?: ReactNode;
  truncated?: boolean;
  onContinue?: () => void;
  showAttribution: boolean;
};

function ReplyActions({
  text,
  actions,
  incomplete,
}: {
  text: string;
  actions: Actions;
  incomplete: boolean;
}) {
  const { onUseReply, onDraftProjectMemory } = actions;
  return (
    <>
      {actions.truncated && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Typeset as="span">已达到本次输出上限，回复未完。</Typeset>
          {actions.onContinue && (
            <Button size="sm" variant="outline" onClick={actions.onContinue}>
              续写到草稿
            </Button>
          )}
        </div>
      )}
      <MessageActions
        text={text}
        incomplete={incomplete}
        onQuote={actions.onQuote}
      >
        {actions.retry}
        {!incomplete && text.trim() && (onUseReply || onDraftProjectMemory) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="max-md:size-11 pointer-coarse:size-11"
                aria-label="更多回复操作"
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuGroup>
                {onUseReply && (
                  <DropdownMenuItem onSelect={() => onUseReply(text)}>
                    {actions.useReplyLabel}
                  </DropdownMenuItem>
                )}
                {onDraftProjectMemory && (
                  <DropdownMenuItem onSelect={() => onDraftProjectMemory(text)}>
                    草拟项目约定
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {!incomplete && actions.custom?.(text)}
        {actions.showAttribution && (
          <Typeset as="span" className="ms-2 text-xs">
            AI 生成
          </Typeset>
        )}
      </MessageActions>
    </>
  );
}

// The same article and interactive children survive the live → committed
// transition. Only committed public messages get copy, quote and write actions.
export function ConversationReply({
  text,
  citations,
  live,
  incomplete = false,
  apply,
  nextInput,
  actions,
  body,
  children,
}: {
  text: string;
  citations?: ReadonlyMap<string, ReactNode>;
  live: boolean;
  incomplete?: boolean;
  apply?: (value: string) => void;
  nextInput?: string;
  actions?: Actions;
  body?: ReactNode;
  children?: ReactNode;
}) {
  const partial = incomplete || !!actions?.truncated;
  const hasActions = !!actions && !unverifiedStudioQuote(text);
  const actionText = useMemo(
    () => (hasActions ? readableReply(text) : ""),
    [hasActions, text],
  );
  return (
    <ChatPanelAssistantMessage aria-busy={live || undefined}>
      <ReplyCitations.Provider value={citations}>
        {body ?? (
          <StudioReply
            text={text}
            live={live}
            incomplete={partial}
            apply={apply}
            onAsk={actions?.onAskShot}
            nextInput={nextInput}
          />
        )}
      </ReplyCitations.Provider>
      {children}
      {hasActions && (
        <ReplyActions
          text={actionText}
          actions={actions}
          incomplete={partial}
        />
      )}
    </ChatPanelAssistantMessage>
  );
}
