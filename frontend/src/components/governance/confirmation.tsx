"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { toast } from "@/components/feedback/notification";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { useEffect, useId, useRef, useState } from "react";
import { reauthenticate } from "@/api/identity";
import { RequestError } from "@/lib/request";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogHeader,
  DialogFooter,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import {
  AlertDialog,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { AppAlertDialogContent as AlertDialogContent } from "@/components/shared-ui/alert-dialog";
export type ConfirmAction = {
  title: string;
  effect: string;
  reason?: boolean;
  password?: boolean;
  confirmLabel?: string;
  destructive?: boolean;
  successMessage?: string;
  run: (
    reason: string,
    signal: AbortSignal,
    requestID: string,
  ) => Promise<unknown>;
};
export function Confirmation({
  action,
  onClose,
  onDone,
}: {
  action: ConfirmAction | null;
  onClose: () => void;
  onDone: () => Promise<void> | void;
}) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [conflicted, setConflicted] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const requestID = useRef(crypto.randomUUID());
  useEffect(
    () => () => {
      flight.current?.abort();
    },
    [],
  );
  async function submit() {
    if (!action || locked.current || conflicted) return;
    locked.current = true;
    setPending(true);
    setError("");
    const c = new AbortController();
    flight.current = c;
    try {
      if (action.password !== false)
        await reauthenticate({ password }, { signal: c.signal });
      setPassword("");
      await action.run(reason.trim(), c.signal, requestID.current);
      if (!c.signal.aborted) {
        if (action.successMessage) toast.success(action.successMessage);
        await onDone();
        onClose();
      }
    } catch (e) {
      if (!c.signal.aborted) {
        setError(
          e instanceof RequestError &&
            e.status === 409 &&
            e.code === "revision_conflict"
            ? "资料已经变化，已重新读取。请关闭后核对最新状态再操作。"
            : authErrorMessage(e),
        );
        if (e instanceof RequestError && e.status === 409) {
          setConflicted(true);
          await onDone();
        }
      }
    } finally {
      locked.current = false;
      if (!c.signal.aborted) setPending(false);
    }
  }
  if (action?.reason === false && action.password === false) {
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open && !pending) onClose();
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-all">
              {action.title}
            </AlertDialogTitle>
            <AlertDialogDescription>{action.effect}</AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <FeedbackToast message={error} /> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant={action.destructive ? "destructive" : "default"}
              disabled={pending || conflicted}
              onClick={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {pending ? "正在处理…" : (action.confirmLabel ?? "确认")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  return (
    <Dialog
      open={Boolean(action)}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{action?.title}</DialogTitle>
          <DialogDescription>{action?.effect}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FieldGroup>
            {action?.reason ? (
              <Field data-disabled={pending}>
                <FieldLabel htmlFor={`${id}-reason`}>操作原因</FieldLabel>
                <Textarea
                  id={`${id}-reason`}
                  required
                  minLength={5}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  disabled={pending}
                />
              </Field>
            ) : null}
            {action?.password !== false ? (
              <Field data-disabled={pending}>
                <FieldLabel htmlFor={`${id}-password`}>当前密码</FieldLabel>
                <Input
                  id={`${id}-password`}
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={pending}
                />
              </Field>
            ) : null}
          </FieldGroup>
          {error ? <FeedbackToast message={error} /> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              variant={action?.destructive ? "destructive" : "default"}
              disabled={
                conflicted ||
                pending ||
                (action?.reason && reason.trim().length < 5) ||
                (!password && action?.password !== false)
              }
            >
              {pending ? "正在处理…" : (action?.confirmLabel ?? "确认操作")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
