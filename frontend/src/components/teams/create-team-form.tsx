"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { createTeam } from "@/api/identity";
import { authErrorMessage } from "@/components/auth/contracts";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldError,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

export function CreateTeamForm({
  onCreated,
  onCancel,
  pending,
  setPending,
}: {
  onCreated: (id: string) => void;
  onCancel?: () => void;
  pending: boolean;
  setPending: (value: boolean) => void;
}) {
  const { refresh, teamCreationEnabled } = useSpace();
  const input = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const [name, setName] = useState("");

  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ name: string; key: string } | null>(null);
  const valid = [...name.trim()].length >= 2 && [...name.trim()].length <= 50;
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || request.current || teamCreationEnabled === false) return;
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
      onCreated(team.id);
    } catch (error) {
      if (!controller.signal.aborted) setError(authErrorMessage(error));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  const inDialog = Boolean(onCancel);
  useEffect(() => {
    if (inDialog) input.current?.focus();
  }, [inDialog]);
  return (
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
            disabled={pending || teamCreationEnabled === false}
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
      {teamCreationEnabled === false && (
        <p role="status" className="text-sm text-muted-foreground">
          平台暂未开放团队创建。
        </p>
      )}
      <div className="flex justify-end gap-2 pt-2">
        {onCancel || pending ? (
          <Button
            className="h-11"
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onCancel}
          >
            取消
          </Button>
        ) : (
          <Button asChild className="h-11" variant="outline">
            <Link href="/teams">取消</Link>
          </Button>
        )}
        <Button
          className="h-11"
          type="submit"
          disabled={pending || !valid || teamCreationEnabled === false}
        >
          {pending && <Spinner aria-hidden data-icon="inline-start" />}
          {pending ? "正在创建…" : "创建团队"}
        </Button>
      </div>
    </form>
  );
}
