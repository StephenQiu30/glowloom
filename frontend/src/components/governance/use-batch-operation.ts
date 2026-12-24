"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { RequestError } from "@/lib/request";

import { authErrorMessage } from "@/components/auth/contracts";
import { toast } from "@/components/feedback/notification";
import {
  executeBatch,
  type BatchEntry,
  type BatchOutcome,
} from "./batch-execution";
export type BatchAction<T> = {
  title: string;
  effect: string;
  destructive?: boolean;
  confirmLabel?: (count: number) => string;
  reason?: boolean;
  password?: boolean;
  compact?: boolean;
  simpleConfirmation?: boolean;
  label: (row: T) => string;
  prepare: (
    row: T,
    signal: AbortSignal,
    refresh: boolean,
  ) => Promise<{ row: T; skip?: string }>;
  execute: (
    entries: BatchEntry<T>[],
    reason: string,
    signal: AbortSignal,
    password: string,
  ) => Promise<BatchOutcome>;
  recover?: (
    entries: BatchEntry<T>[],
    signal: AbortSignal,
  ) => Promise<BatchOutcome | undefined>;
};
export function useBatchOperation<T extends { id?: string }>(
  onSettled: (successful: string[]) => void,
) {
  const [entries, setEntries] = useState<BatchEntry<T>[]>([]);
  const [action, setAction] = useState<BatchAction<T> | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [denied, setDenied] = useState(false);
  function checkAuthority(error: unknown) {
    if (
      error instanceof RequestError &&
      error.code !== "invalid_credentials" &&
      [401, 403].includes(error.status)
    )
      setDenied(true);
  }
  const lock = useRef(false);
  const flight = useRef<AbortController | null>(null);
  const savedReason = useRef("");
  const trigger = useRef<HTMLElement | null>(null);
  const resultTrigger = useRef<HTMLButtonElement | null>(null);
  const fallbackTrigger = useRef<HTMLElement | null>(null);
  const registerFallbackTrigger = useCallback((element: HTMLElement | null) => {
    fallbackTrigger.current = element;
  }, []);
  const registerResultTrigger = useCallback(
    (element: HTMLButtonElement | null) => {
      resultTrigger.current = element;
    },
    [],
  );
  function restoreFocus() {
    const original = trigger.current;
    const current = original?.isConnected
      ? original
      : original?.id
        ? document.getElementById(original.id)
        : null;
    const target =
      current && !current.matches(":disabled")
        ? current
        : (resultTrigger.current ?? fallbackTrigger.current);
    if (!target?.isConnected) return false;
    target.focus();
    return true;
  }
  useEffect(
    () => () => {
      flight.current?.abort();
    },
    [],
  );
  const unresolved = entries.some((e) => e.status === "unknown");
  const showResult = Boolean(
    action &&
    (busy ||
      error ||
      entries.some((e) => ["failed", "unknown"].includes(e.status))),
  );
  function settle(result: BatchEntry<T>[], succeeded: string[]) {
    onSettled(succeeded);
    if (
      action?.simpleConfirmation &&
      action.confirmLabel &&
      succeeded.length > 0 &&
      result.every(
        (entry) => entry.status === "success" || entry.status === "skipped",
      )
    ) {
      setOpen(false);
      toast.success(`已${action.confirmLabel(succeeded.length)}`);
      return;
    }
    if (
      !action?.compact ||
      result.some((entry) => !["success", "skipped"].includes(entry.status))
    )
      return;
    setOpen(false);
    const count = result.filter((entry) => entry.status === "success").length;
    const skipped = result.filter((entry) => entry.status === "skipped").length;
    toast(
      count
        ? `已${action.title.replace("账号", "")} ${count} 个账号`
        : "没有可执行的账号",
      { description: skipped ? `已跳过 ${skipped} 项` : undefined },
    );
  }
  async function prepare(
    rows: T[],
    next: BatchAction<T>,
    refresh = false,
    origin?: HTMLElement | null,
  ) {
    if (lock.current || unresolved) return;
    trigger.current =
      origin ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    lock.current = true;
    setBusy(true);
    setOpen(true);
    setError("");
    setSubmitted(false);
    setGeneration((value) => value + 1);
    setEntries([]);
    setAction(next);
    const c = new AbortController();
    flight.current = c;
    try {
      const result = await Promise.all(
        rows
          .filter((r) => r.id)
          .map(async (row) => {
            const base: BatchEntry<T> = {
              id: row.id!,
              row,
              label: next.label(row),
              requestId: crypto.randomUUID(),
              status: "ready",
              message: "将执行",
            };
            try {
              const p = await next.prepare(row, c.signal, refresh);
              return {
                ...base,
                row: p.row,
                status: p.skip ? ("skipped" as const) : ("ready" as const),
                message: p.skip ?? "",
              };
            } catch (e) {
              checkAuthority(e);
              return {
                ...base,
                status: "failed" as const,
                message: authErrorMessage(e),
              };
            }
          }),
      );
      if (!c.signal.aborted) setEntries(result);
    } finally {
      lock.current = false;
      if (!c.signal.aborted) setBusy(false);
    }
  }
  async function run(reason: string, password: string, replay = false) {
    if (!action || lock.current || (replay && !action.recover)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const c = new AbortController();
    flight.current = c;
    const succeeded: string[] = [];
    try {
      if (!replay) savedReason.current = reason.trim();
      setSubmitted(true);
      const work = entries.map((e) =>
        replay && e.status === "unknown"
          ? { ...e, status: "ready" as const }
          : e,
      );
      const results = new Map(work.map((entry) => [entry.id, entry]));
      await executeBatch(
        work,
        async (targets) => {
          try {
            return await action.execute(
              targets,
              savedReason.current,
              c.signal,
              action.password ? password : "",
            );
          } catch (error) {
            checkAuthority(error);
            throw error;
          }
        },
        (entry) => {
          results.set(entry.id, entry);
          if (entry.status === "success" || entry.status === "submitted")
            succeeded.push(entry.id);
          setEntries((current) =>
            current.map((e) => (e.id === entry.id ? entry : e)),
          );
        },
        c.signal,
      );
      if (!c.signal.aborted) settle([...results.values()], succeeded);
    } catch (e) {
      if (!c.signal.aborted) {
        checkAuthority(e);
        setError(authErrorMessage(e));
      }
    } finally {
      lock.current = false;
      if (!c.signal.aborted) setBusy(false);
    }
  }
  async function recover() {
    if (!action?.recover || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const c = new AbortController();
    flight.current = c;
    const unknown = entries.filter((e) => e.status === "unknown");
    try {
      if (!unknown.length) return;
      const result = await action.recover(unknown, c.signal);
      if (c.signal.aborted) return;
      if (!result) {
        setError("尚未找到成功回执。可继续查询或使用原请求恢复。");
        return;
      }
      const updated = entries.map((e) =>
        e.status === "unknown"
          ? {
              ...e,
              status: result.status ?? ("success" as const),
              message: result.message,
            }
          : e,
      );
      setEntries(updated);
      settle(
        updated,
        unknown.map((e) => e.id),
      );
    } catch (e) {
      if (!c.signal.aborted) {
        checkAuthority(e);
        setError(authErrorMessage(e));
      }
    } finally {
      lock.current = false;
      if (!c.signal.aborted) setBusy(false);
    }
  }
  return {
    entries,
    generation,
    denied,
    action,
    open,
    setOpen,
    busy,
    error,
    submitted,
    unresolved,
    showResult,
    registerResultTrigger,
    registerFallbackTrigger,
    restoreFocus,
    prepare,
    run,
    recover,
    retry: () =>
      action &&
      prepare(
        entries.filter((e) => e.status === "failed").map((e) => e.row),
        action,
        true,
      ),
  };
}
