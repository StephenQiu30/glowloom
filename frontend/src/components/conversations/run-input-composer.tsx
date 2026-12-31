"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { submitRunInput } from "@/api/agent";
import { captureRequestContext, RequestError } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { FieldError, FieldDescription } from "@/components/ui/field";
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
import { useRunInputWithdrawal } from "./run-input-withdrawals";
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
  const [submission, setSubmission] = useState<{
    runID: string;
    input: API.RunInput;
  }>();
  const submitted = submission?.input;
  // The authenticated event can precede the POST response, or replace a
  // lost response on reconnect. Never acknowledge by content alone.
  const acknowledged =
    submission &&
    c.runMap[submission.runID]?.snapshot?.events?.some(
      ({ event_type, payload }) =>
        event_type === "run.input.queued" &&
        payload.attempt === submission.input.attempt &&
        payload.request_id === submission.input.request_id &&
        payload.content === submission.input.content &&
        payload.mode === submission.input.mode,
    );

  const [sending, setSending] = useState(false);
  const flight = useRef<{
    controller: AbortController;
    input: API.RunInput;
    confirm: () => void;
  } | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const resumeEditing = useRef(false);
  useEffect(() => {
    const active = flight.current;
    if (active && acknowledged && active.input === submitted) active.confirm();
  }, [acknowledged, submitted]);
  useEffect(
    () => () => {
      flight.current?.controller.abort();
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
    const prior = submission?.runID === rid ? submission.input : undefined;
    const input: API.RunInput =
      prior &&
      prior.attempt === attempt &&
      prior.content === text &&
      prior.mode === mode
        ? prior
        : { request_id: crypto.randomUUID(), attempt, content: text, mode };
    const controller = new AbortController();
    const queued = new Promise<void>((confirm) => {
      flight.current = { controller, input, confirm };
    });
    setSending(true);
    setSubmission({ runID: rid, input });
    setError("");
    try {
      const response = submitRunInput(
        { pid: projectID, sid: run.session_id, rid },
        input,
        { signal: controller.signal },
      ).then((receipt: API.RunInputReceipt) => {
        if (
          receipt?.run_id !== rid ||
          receipt?.request_id !== input.request_id ||
          receipt?.attempt !== attempt ||
          !Number.isSafeInteger(receipt.sequence) ||
          receipt.sequence < 1
        )
          throw new Error("invalid_receipt");
      });
      // Settle once. Neither a delayed response nor a delayed transport
      // failure may reset the next draft or take focus from another action.
      await Promise.race([response, queued]);
      if (controller.signal.aborted || !isCurrent()) return;
      edit("", "");
      // The receipt confirms queueing only. Refresh authoritative events if
      // the live connection went away while this request was in flight.
      if (c.connection !== "connected") void c.loadRun(rid);
    } catch (error) {
      if (controller.signal.aborted || !isCurrent()) return;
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
  function edit(attempt: string, text: string) {
    setError("");
    setSubmission(undefined);
    setDraft({ attempt, text });
  }
  const withdrawal = useRunInputWithdrawal();
  const result = withdrawal?.result;
  const recovered = result?.status === "confirmed" ? result.target : undefined;
  // Decide only once per receipt, before committing the editor. Emptying
  // an occupied draft later must not implicitly confirm a pending merge.
  const [handled, setHandled] = useState<{ id: string; restored: boolean }>();
  const arrival = recovered && recovered.attempt + "/" + recovered.entry.id;
  if (enabled && recovered && arrival && handled?.id !== arrival) {
    const restored = !draft.text && !sending && !acknowledged;
    setHandled({ id: arrival, restored });
    if (restored) {
      setSelection({ attempt: recovered.attempt, mode: recovered.entry.mode });
      edit(recovered.attempt, recovered.entry.text);
    }
  }
  const restored = handled?.restored && handled.id === arrival;
  useEffect(() => {
    if (!restored || !recovered) return;
    withdrawal?.dismiss();
    if (
      attempt === recovered.attempt &&
      document.activeElement === document.body
    )
      editor.current?.focus({ preventScroll: true });
  }, [restored, attempt, recovered, withdrawal]);
  const notice = withdrawal &&
    !restored &&
    result &&
    result.status !== "pending" && (
      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm max-sm:[&_button]:min-h-11 pointer-coarse:[&_button]:min-h-11">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <Typeset as="span" role="status" className="text-muted-foreground">
            {recovered
              ? "已撤回，当前输入已保留"
              : result.status === "conflict"
                ? "补充已进入处理或排队已结束，无法撤回。"
                : "未确认撤回结果，输入已保留。"}
          </Typeset>
          {recovered && (
            <FieldDescription className="max-h-24 overflow-auto wrap-anywhere whitespace-pre-wrap">
              {recovered.entry.text}
            </FieldDescription>
          )}
        </div>
        {recovered && (
          <Button
            size="sm"
            variant="outline"
            disabled={sending}
            onClick={() => {
              edit(
                draft.attempt,
                [draft.text, recovered.entry.text].filter(Boolean).join("\n"),
              );
              withdrawal.dismiss();
              editor.current?.focus();
            }}
          >
            合并到草稿
          </Button>
        )}
        {result.status === "uncertain" && (
          <Button size="sm" variant="outline" onClick={withdrawal.retry}>
            重新核对
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={withdrawal.dismiss}>
          {recovered ? "仅保留原稿" : "关闭"}
        </Button>
      </div>
    );
  // A recovered event may arrive after the request has already failed.
  // Retire the draft once, before switching runs can hide its receipt.
  if (!sending && acknowledged) edit("", "");
  if (!enabled) return children;
  if (!attempt || !run || stale)
    return (
      <>
        {notice}
        {(stale || sending) && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm max-sm:[&_button]:min-h-11 pointer-coarse:[&_button]:min-h-11">
            <div className="min-w-0 flex-1 max-sm:basis-full">
              <Typeset
                as="span"
                role="status"
                className="text-muted-foreground"
              >
                {sending
                  ? "正在核对回执"
                  : error ||
                    (attempt
                      ? "当前任务已切换，补充未发送"
                      : "本轮已结束，补充未发送")}
              </Typeset>
              <FieldDescription className="line-clamp-3 wrap-anywhere whitespace-pre-wrap">
                {text}
              </FieldDescription>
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
    <>
      {notice}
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
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            if (
              event.key === "Escape" &&
              !event.repeat &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey
            ) {
              event.preventDefault();
              if (!c.stopping) void c.stop();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(event.currentTarget);
            }
          }}
        />
        {!acknowledged && (error || tooLong) && (
          <FieldError className="px-2">
            {tooLong ? "每次最多输入 4000 个字符" : error}
          </FieldError>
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
              title="停止 (Esc)"
              aria-keyshortcuts="Escape"
              aria-label={c.stopping ? "正在停止" : "停止"}
              onClick={() => void c.stop()}
            />
          </ComposerActions>
        </ComposerToolbar>
      </ComposerBar>
    </>
  );
}
