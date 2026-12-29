"use client";

import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Copy, Ellipsis, Quote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { StudioReply } from "./studio-reply";
import { ReplyCitations } from "@/components/ui/assistant-ui/elements/markdown-text";
import { markdownQuote } from "@/lib/markdown";
import { readableReply } from "./studio-ui";
import { readScreenplay } from "./screenplay-reply";
import { readStoryboardTable, storyboardBlocks } from "./storyboard-table";
import type { AskAboutShot } from "./storyboard-view";
import { quotedShotLabel } from "./shot-quote";

const iconClass = "max-md:size-11 pointer-coarse:size-11";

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
    if (!shot || !label) return <span>原分镜已变化，请重新选择</span>;
    return (
      <span>
        {[label, round, "版本 " + shot.version.slice(0, 8)]
          .filter(Boolean)
          .join(" · ")}
      </span>
    );
  }
  const value = readableReply(text);
  const script = readScreenplay(value);
  if (script)
    return (
      <span>
        {script.title} ·{" "}
        {script.scenes.length === 1
          ? script.scenes[0].name
          : script.scenes.length + " 场"}
      </span>
    );
  if (value.includes("|") && /镜号|镜头|分镜/u.test(value)) {
    const boards = storyboardBlocks(value);
    const total = boards.reduce((sum, board) => sum + board.shots.length, 0);
    if (boards.length > 1)
      return (
        <span>
          分镜 · {boards.length} 组 · {total} 镜
        </span>
      );
    if (total) return <span>分镜 · {total} 镜</span>;
  } else if (!value.includes("|")) {
    const board = readStoryboardTable(value);
    if (board) return <span>分镜 · {board.shots.length} 镜</span>;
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
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">(
    "idle",
  );
  useEffect(() => {
    if (copyState !== "copied") return;
    const handle = setTimeout(() => setCopyState("idle"), 1800);
    return () => clearTimeout(handle);
  }, [copyState]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }
  const { onUseReply, onDraftProjectMemory } = actions;
  const copyLabel = incomplete ? "复制未完回复" : "复制回复";
  return (
    <>
      {actions.truncated && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>已达到本次输出上限，回复未完。</span>
          {actions.onContinue && (
            <Button size="sm" variant="outline" onClick={actions.onContinue}>
              续写到草稿
            </Button>
          )}
        </div>
      )}
      <footer
        aria-label="回复操作"
        className="mt-1.5 flex flex-wrap items-center gap-0.5 text-muted-foreground"
      >
        <Button
          variant="ghost"
          size="icon-sm"
          className={iconClass}
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => void copy()}
        >
          {copyState === "copied" ? <Check /> : <Copy />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className={iconClass}
          title="引用"
          aria-label="引用"
          disabled={!actions.onQuote}
          onClick={(event) => actions.onQuote?.(event.currentTarget)}
        >
          <Quote />
        </Button>
        {actions.retry}
        {!incomplete && text.trim() && (onUseReply || onDraftProjectMemory) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className={iconClass}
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
          <span className="ms-2 text-xs">AI 生成</span>
        )}
        {copyState === "copied" && (
          <span role="status" className="sr-only">
            {incomplete ? "已复制未完回复" : "已复制回复"}
          </span>
        )}
        {copyState === "error" && (
          <FeedbackToast
            message="复制未完成，请选择文字复制"
            onDismiss={() => setCopyState("idle")}
          />
        )}
      </footer>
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
  const hasActions = !!actions;
  const actionText = useMemo(
    () => (hasActions ? readableReply(text) : ""),
    [hasActions, text],
  );
  return (
    <article className="min-w-0" aria-busy={live || undefined}>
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
      {actions && (
        <ReplyActions
          text={actionText}
          actions={actions}
          incomplete={partial}
        />
      )}
    </article>
  );
}
