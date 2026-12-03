"use client";
import { cn } from "cn";
import styles from "@/components/teams/team-controls.module.css";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import { useRouter } from "next/navigation";
import { createTeam } from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Input } from "@/components/ui/input";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

export function CreateTeamDialog({ open, ...props }: Props) {
  if (!open) return null;
  return <CreateTeamForm {...props} />;
}

function CreateTeamForm({
  onOpenChange,
  onCreated,
  returnFocusRef,
}: Omit<Props, "open">) {
  const router = useRouter();
  const { refresh } = useSpace();
  const formId = useId();
  const nameId = useId();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ name: string; key: string } | null>(null);
  const valid = [...name.trim()].length >= 2 && [...name.trim()].length <= 50;
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || request.current) return;
    const trimmed = name.trim();
    if (attempt.current?.name !== trimmed) {
      attempt.current = { name: trimmed, key: crypto.randomUUID() };
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const team = await createTeam(
        { name: trimmed },
        {
          signal: controller.signal,
          headers: { "Idempotency-Key": attempt.current.key },
        },
      );
      if (controller.signal.aborted) return;
      await refresh();
      if (controller.signal.aborted) return;
      onOpenChange(false);
      router.push(`/teams/${encodeURIComponent(team.id)}`);
      onCreated?.();
    } catch (error) {
      if (!controller.signal.aborted) setError(authErrorMessage(error));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !pending) onOpenChange(false);
      }}
    >
      <DialogContent
        className={cn("sm:max-w-sm", styles.controls)}
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (returnFocusRef?.current) {
            event.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>创建团队</DialogTitle>
          <DialogDescription>创建后，你将成为团队管理员。</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={nameId}>团队名称</FieldLabel>
              <Input
                id={nameId}
                required
                placeholder="输入 2 至 50 个字"
                value={name}
                disabled={pending}
                onChange={(e) => {
                  setName(e.target.value);
                  setError("");
                }}
              />
              {error ? <FieldError>{error}</FieldError> : null}
            </Field>
          </FieldGroup>
        </form>
        <DialogFooter separated>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button type="submit" form={formId} disabled={pending || !valid}>
            {pending && <Spinner aria-hidden data-icon="inline-start" />}
            {pending ? "正在创建…" : "创建团队"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
