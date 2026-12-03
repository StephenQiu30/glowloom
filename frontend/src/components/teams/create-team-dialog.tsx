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
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { createTeam } from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import { useSpace } from "@/components/spaces/space-context";
import { Card } from "@/components/ui/card";
import { IconAction } from "@/components/ui/icon-action";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogClose,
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
  const { refresh, selected } = useSpace();
  const input = useRef<HTMLInputElement>(null);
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
        className={cn(styles.createSurface, styles.controls)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (returnFocusRef?.current) {
            event.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
      >
        <header className={styles.createTopbar}>
          <span className="truncate text-sm text-muted-foreground">
            {selected?.name ?? "个人空间"}
          </span>
          <DialogClose asChild>
            <IconAction
              icon={X}
              label="取消"
              variant="secondary"
              disabled={pending}
              className="size-11 rounded-full"
            />
          </DialogClose>
        </header>
        <Card className={styles.createCard}>
          <DialogHeader className="gap-1.5">
            <DialogTitle className="text-[1.375rem] leading-7">
              创建团队
            </DialogTitle>
            <DialogDescription>创建后，你将成为团队管理员。</DialogDescription>
          </DialogHeader>
          <form className="grid gap-2.5" onSubmit={submit} aria-busy={pending}>
            <FieldGroup>
              <Field className="gap-1.5" data-disabled={pending || undefined}>
                <FieldLabel className="leading-5" htmlFor={nameId}>
                  团队名称
                </FieldLabel>
                <Input
                  ref={input}
                  className="h-11"
                  id={nameId}
                  required
                  placeholder="输入 2 至 50 个字"
                  value={name}
                  disabled={pending}
                  aria-describedby={error ? nameId + "-error" : undefined}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError("");
                  }}
                />
                {error ? (
                  <FieldError id={nameId + "-error"}>{error}</FieldError>
                ) : null}
              </Field>
            </FieldGroup>
            <Button
              className="h-11 w-full rounded-full"
              type="submit"
              disabled={pending || !valid}
            >
              {pending && <Spinner aria-hidden data-icon="inline-start" />}
              {pending ? "正在创建…" : "创建团队"}
            </Button>
          </form>
        </Card>
      </DialogContent>
    </Dialog>
  );
}
