"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { submitRunInput } from "@/api/agent";
import { captureRequestContext, RequestError } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ComposerActions,
  ComposerBar,
  ComposerSend,
  ComposerToolbar,
} from "@/components/ui/assistant-ui/elements/composer";
import type { ConversationController } from "./use-conversation";
import { inputAttempt } from "./conversation-live";
import { ContextRing } from "./context-ring";

export function appendConversationDraft(
  c: ConversationController,
  text: string,
) {
  const { document } = c.draft;
  c.changeDraft({
    ...c.draft,
    document: {
      ...document,
      content: [
        ...(document.content.some((p) => p.content?.length)
          ? document.content
          : []),
        { type: "paragraph", content: [{ type: "text", text }] },
      ],
    },
  });
}

// Ordinary drafts and references stay in the rich composer. A live input is
// strictly plain text, tied to an attempt and backed by a durable receipt.
export function RunInputComposer({
  conversation: c,
  projectID,
  enabled,
  onRestore,
  children,
}: {
  conversation: ConversationController;
  projectID: string;
  enabled: boolean;
  onRestore?: () => void;
  children: ReactNode;
}) {
  const run = c.activeRunID ? c.runMap[c.activeRunID]?.snapshot : undefined;
  const attempt = enabled ? inputAttempt(run) : undefined;
  const [selection, setSelection] =
    useState<Pick<API.RunInput, "attempt" | "mode">>();
  const mode =
    selection && selection.attempt === attempt ? selection.mode : "steer";
  const [draft, setDraft] = useState({ attempt: "", text: "" });
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState<API.RunInput>();
  // A lost HTTP response may be followed by the authenticated event or a
  // reloaded snapshot. Reconcile the exact request without clearing later edits.
  const acknowledged =
    uncertain &&
    run?.events?.some(
      ({ event_type, payload }) =>
        event_type === "run.input.queued" &&
        payload.attempt === uncertain.attempt &&
        payload.request_id === uncertain.request_id &&
        payload.content === uncertain.content &&
        payload.mode === uncertain.mode,
    );

  const [sending, setSending] = useState(false);
  const last = useRef<API.RunInput | null>(null);
  const flight = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const resumeEditing = useRef(false);
  useEffect(
    () => () => {
      flight.current?.abort();
    },
    [],
  );
  const text = acknowledged ? "" : draft.text.trim();
  const tooLong = Array.from(text).length > 4000;
  const stale = !!text && attempt !== draft.attempt;
  useEffect(() => {
    if (!resumeEditing.current || stale || !editor.current) return;
    resumeEditing.current = false;
    if (document.activeElement === document.body) editor.current.focus();
  }, [attempt, stale]);
  const disabled =
    !attempt || stale || !text || tooLong || c.stopping || sending;
  async function send(trigger: HTMLElement) {
    if (!run || !attempt || disabled || flight.current) return;
    const field = editor.current;
    const { isCurrent } = captureRequestContext();
    const rid = run.root_run_id;
    const prior = last.current;
    const input: API.RunInput =
      prior &&
      prior.attempt === attempt &&
      prior.content === text &&
      prior.mode === mode
        ? prior
        : { request_id: crypto.randomUUID(), attempt, content: text, mode };
    last.current = input;
    const controller = new AbortController();
    flight.current = controller;
    setSending(true);
    setUncertain(undefined);
    setError("");
    try {
      const receipt: API.RunInputReceipt = await submitRunInput(
        { pid: projectID, sid: run.session_id, rid },
        input,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || !isCurrent()) return;
      if (
        receipt?.run_id !== rid ||
        receipt?.request_id !== input.request_id ||
        receipt?.attempt !== attempt ||
        !Number.isSafeInteger(receipt.sequence) ||
        receipt.sequence < 1
      )
        throw new Error("invalid_receipt");
      setDraft({ text: "", attempt: "" });
      setSelection(undefined);
      last.current = null;
      // The receipt confirms queueing only. Refresh authoritative events if
      // the live connection went away while this request was in flight.
      if (c.connection !== "connected") void c.loadRun(rid);
    } catch (error) {
      if (controller.signal.aborted || !isCurrent()) return;
      setUncertain(input);
      const conflict = error instanceof RequestError && error.status === 409;
      setError(
        conflict
          ? "当前任务已不能接收补充，输入已保留。"
          : "未收到回执，输入已保留。可重试原请求。",
      );
      void c.loadRun(rid);
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) {
        setSending(false);
        // A receipt can arrive after the reader has moved to the transcript
        // or a prompt card. Only restore focus in the original editor.
        const active = document.activeElement;
        if (
          field &&
          field === editor.current &&
          (active === trigger || active === document.body)
        )
          field.focus({ preventScroll: true });
      }
    }
  }
  if (!enabled) return children;
  function edit(attempt: string, text: string) {
    last.current = null;
    setError("");
    setUncertain(undefined);
    setDraft({ attempt, text });
  }
  if (!attempt || !run || stale)
    return (
      <>
        {(stale || sending) && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm max-sm:[&_button]:min-h-11 pointer-coarse:[&_button]:min-h-11">
            <div className="min-w-0 flex-1 max-sm:basis-full">
              <span role="status" className="text-muted-foreground">
                {sending
                  ? "正在核对回执"
                  : error ||
                    (attempt
                      ? "当前任务已切换，补充未发送"
                      : "本轮已结束，补充未发送")}
              </span>
              <p className="line-clamp-3 wrap-anywhere whitespace-pre-wrap">
                {text}
              </p>
            </div>
            {!sending && (
              <>
                {attempt ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      resumeEditing.current = true;
                      edit(attempt, text);
                    }}
                  >
                    继续编辑
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={c.active}
                    onClick={() => {
                      appendConversationDraft(c, text);
                      edit("", "");
                      onRestore?.();
                    }}
                  >
                    放入草稿
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => edit("", "")}>
                  丢弃
                </Button>
              </>
            )}
          </div>
        )}
        {children}
      </>
    );
  return (
    <ComposerBar
      role="group"
      aria-label="运行中输入"
      className="conversation-composer @container/composer min-w-0 text-left"
    >
      <Textarea
        ref={editor}
        rows={1}
        aria-label={mode === "steer" ? "调整内容" : "追问内容"}
        placeholder={
          mode === "steer" ? "补充要求，下一步生效" : "本轮结束后追问"
        }
        className="max-h-40 min-h-11 resize-none border-none bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
        value={acknowledged ? "" : draft.text}
        readOnly={sending}
        onChange={(e) => edit(attempt, e.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.nativeEvent.keyCode !== 229
          ) {
            event.preventDefault();
            void send(event.currentTarget);
          }
        }}
      />
      {!acknowledged && (error || tooLong) && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {tooLong ? "每次最多输入 4000 个字符" : error}
        </p>
      )}
      <ComposerToolbar className="flex-wrap">
        <ToggleGroup
          type="single"
          aria-label="补充方式"
          spacing={1}
          size="sm"
          value={mode}
          disabled={sending}
          onValueChange={(value) => {
            if (value === "steer" || value === "follow_up") {
              if (acknowledged) edit(attempt, "");
              setSelection({ attempt, mode: value });
              setError("");
              editor.current?.focus();
            }
          }}
        >
          <ToggleGroupItem
            value="steer"
            aria-label="调整本轮"
            className="max-md:min-h-11 pointer-coarse:min-h-11"
          >
            调整本轮
          </ToggleGroupItem>
          <ToggleGroupItem
            value="follow_up"
            aria-label="追问"
            className="max-md:min-h-11 pointer-coarse:min-h-11"
          >
            追问
          </ToggleGroupItem>
        </ToggleGroup>
        <ComposerActions className="ml-auto">
          <ContextRing run={run} models={c.models} />
          {(!!text || sending) && (
            <ComposerSend
              streaming={false}
              idle={disabled}
              disabled={disabled}
              aria-label={mode === "steer" ? "发送调整" : "排队追问"}
              aria-busy={sending}
              title={mode === "steer" ? "发送调整" : "排队追问"}
              onClick={(event) => void send(event.currentTarget)}
            />
          )}
          <ComposerSend
            streaming
            idle={false}
            disabled={c.stopping}
            title="停止"
            aria-label={c.stopping ? "正在停止" : "停止"}
            onClick={() => void c.stop()}
          />
        </ComposerActions>
      </ComposerToolbar>
    </ComposerBar>
  );
}
