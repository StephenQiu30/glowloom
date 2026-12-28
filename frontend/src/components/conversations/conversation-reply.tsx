"use client";

import { memo, useEffect, useState, type ReactNode } from "react";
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
import { readableReply } from "./studio-ui";
import { readScreenplay } from "./screenplay-reply";
import { readStoryboardTable } from "./storyboard-table";
import type { AskAboutShot } from "./storyboard-view";
import { MarkdownContent } from "@/components/canvas-editor/runtime/components/editor/markdown-content.tsx";

const iconClass = "max-md:size-11 pointer-coarse:size-11";

export const ReplyQuote = memo(function ReplyQuote({
  text,
  drama,
}: {
  text: string;
  drama?: boolean;
}) {
  const script = readScreenplay(text);
  if (script)
    return (
      <span>
        {script.title} ·{" "}
        {script.scenes.length === 1
          ? script.scenes[0].name
          : script.scenes.length + " 场"}
      </span>
    );
  const value = drama ? readableReply(text) : text;
  const board = readStoryboardTable(value);
  if (board) return <span>分镜 · {board.shots.length} 镜</span>;
  return <MarkdownContent value={value} plainText />;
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

function ReplyActions({ text, actions }: { text: string; actions: Actions }) {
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
          aria-label="复制回复"
          title="复制回复"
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
        {text.trim() && (onUseReply || onDraftProjectMemory) ? (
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
        {actions.custom?.(text)}
        {actions.showAttribution && (
          <span className="ms-2 text-xs">AI 生成</span>
        )}
        {copyState === "copied" && (
          <span role="status" className="sr-only">
            已复制回复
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
  live,
  apply,
  nextInput,
  actions,
  body,
  children,
}: {
  text: string;
  live: boolean;
  apply?: (value: string) => void;
  nextInput?: string;
  actions?: Actions;
  body?: ReactNode;
  children?: ReactNode;
}) {
  const className =
    "min-w-0 text-[15px] leading-[1.7] wrap-anywhere [&_a]:underline [&_a]:underline-offset-2 [&_li]:my-1 [&_p]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&>:first-child]:mt-0 [&>:last-child]:mb-0";
  return (
    <article className="min-w-0" aria-busy={live || undefined}>
      {body ?? (
        <StudioReply
          text={text}
          live={live}
          className={className}
          apply={apply}
          onAsk={actions?.onAskShot}
          nextInput={nextInput}
        />
      )}
      {children}
      {actions && <ReplyActions text={readableReply(text)} actions={actions} />}
    </article>
  );
}
