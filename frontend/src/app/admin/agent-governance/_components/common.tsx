"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import { RefreshCw } from "lucide-react";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ButtonGroup } from "@/components/ui/button-group";
import { IconAction } from "@/components/ui/icon-action";
import { TextFilter } from "@/components/governance/query-controls";
import { isProjectID } from "@/components/projects/project";
import { ContentState } from "@/components/layout/content-state";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import { Field, FieldSet, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";

export function GovernanceToolbar({
  filters,
  children,
}: {
  filters?: ReactNode;
  children?: ReactNode;
}) {
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  return (
    <PageActionToolbar label="Agent 治理操作" filters={filters}>
      <ButtonGroup aria-label="治理工具">
        <IconAction
          label="刷新数据"
          variant="outline"
          icon={RefreshCw}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void mutate(() => true).finally(() => setBusy(false));
          }}
        />
        {children}
      </ButtonGroup>
    </PageActionToolbar>
  );
}

export function ProjectFilter({
  project,
  onApply,
}: {
  project: string;
  onApply: (id: string) => void;
}) {
  return (
    <TextFilter
      label="项目 ID"
      value={project}
      validate={(id) =>
        id && !isProjectID(id) ? "请填写有效的项目 ID" : undefined
      }
      onApply={(id) => onApply(id.toLowerCase())}
    />
  );
}

export function QueryState({
  error,
  retry,
}: {
  error: unknown;
  retry: () => unknown;
}) {
  return error ? (
    <ContentState
      state="error"
      title="暂时无法读取"
      description={readErrorMessage(error)}
      actions={
        <Button variant="outline" size="sm" onClick={() => void retry()}>
          重新读取
        </Button>
      }
    />
  ) : (
    <ContentState state="loading" title="正在读取" />
  );
}
export function TextField({
  label,
  ...props
}: React.ComponentProps<typeof Input> & { label: string }) {
  const id = useId();
  return (
    <Field className="min-w-0">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input {...props} id={id} />
    </Field>
  );
}
export function ActiveSwitch({ initial }: { initial: boolean }) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <Switch id={id} name="active" defaultChecked={initial} />
      <FieldLabel htmlFor={id}>启用</FieldLabel>
    </Field>
  );
}
export function value(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}
export function pct(x: unknown) {
  return typeof x === "number" && Number.isFinite(x)
    ? (100 * x).toFixed(1) + "%"
    : "—";
}
export function date(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}
export class InputProblem extends Error {}
export function objectInput(
  data: FormData,
  key: string,
  label: string,
): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value(data, key) || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {}
  throw new InputProblem(label + "需要填写有效的 JSON 对象");
}

export function SaveForm({
  children,
  submitLabel,
  save,
  done,
}: {
  children: ReactNode;
  submitLabel: string;
  save: (data: FormData) => Promise<unknown>;
  done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (flight.current) return;
        const data = new FormData(e.currentTarget);
        flight.current = true;
        setBusy(true);
        try {
          await save(data);
          toast.success("已保存");
          done();
        } catch (cause) {
          toast.error(
            cause instanceof InputProblem
              ? cause.message
              : cause instanceof RequestError && cause.status === 409
                ? "记录已变化或与已有配置冲突，请刷新核对。"
                : cause instanceof RequestError && cause.status === 400
                  ? "请检查填写内容和允许的操作。"
                  : readErrorMessage(cause),
          );
        } finally {
          flight.current = false;
          setBusy(false);
        }
      }}
    >
      <FieldSet className="grid min-w-0 gap-4" disabled={busy}>
        {children}
      </FieldSet>
      <Button type="submit" disabled={busy} className="justify-self-end">
        {submitLabel}
      </Button>
    </form>
  );
}
