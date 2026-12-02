"use client";
import { useId, useState } from "react";
import { FunnelX, SlidersHorizontal } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { IconAction } from "@/components/ui/icon-action";
import { Button } from "@/components/ui/button";
import { FieldGroup, Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelectOption,
  NativeSelect,
} from "@/components/ui/native-select";
import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetTrigger,
  SheetContent,
} from "@/components/ui/sheet";

export function filterQuery(
  draft: Record<string, string>,
  maxDays?: number,
): Record<string, string> {
  const query = Object.fromEntries(
    Object.entries(draft)
      .filter(([, v]) => v.trim())
      .map(([k, v]) => [k, v.trim()]),
  );
  if (Boolean(query.from) !== Boolean(query.to))
    throw new Error("请同时填写开始和结束时间");
  if (query.from && query.to) {
    const from = Date.parse(`${query.from}+08:00`),
      to = Date.parse(`${query.to}+08:00`);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from)
      throw new Error("结束时间必须晚于开始时间");
    if (maxDays !== undefined && to - from > maxDays * 86400000)
      throw new Error(`请选择不超过${maxDays}天的有效时间范围`);
    query.from = new Date(from).toISOString();
    query.to = new Date(to).toISOString();
  }
  return query;
}

export type FilterField = {
  key: string;
  label: string;
  type?: string;
  options?: readonly (readonly [string, string])[];
};
export const dateFields: FilterField[] = [
  { key: "from", label: "开始时间", type: "datetime-local" },
  { key: "to", label: "结束时间（不含）", type: "datetime-local" },
];
type FilterControl =
  | {
      draft: Record<string, string>;
      onDraftChange: (draft: Record<string, string>) => void;
      applied: Record<string, string>;
    }
  | { draft?: never; onDraftChange?: never; applied?: never };
export function TableFilters({
  fields,
  maxDays,
  onApply,
  defaults = {},
  draft: controlledDraft,
  onDraftChange,
  applied: controlledApplied,
}: {
  fields: FilterField[];
  maxDays?: number;
  onApply: (query: Record<string, string>) => void;
  defaults?: Record<string, string>;
} & FilterControl) {
  const [localDraft, setLocalDraft] =
    useState<Record<string, string>>(defaults);
  const [open, setOpen] = useState(false);
  const [localApplied, setLocalApplied] = useState(defaults);
  const draft = controlledDraft ?? localDraft;
  const applied = controlledApplied ?? localApplied;
  function setDraft(value: Record<string, string>) {
    if (onDraftChange) onDraftChange(value);
    else setLocalDraft(value);
  }
  function setApplied(value: Record<string, string>) {
    if (controlledApplied === undefined) setLocalApplied(value);
  }
  const appliedCount = Object.entries(applied).filter(
    ([key, value]) => value && value !== defaults[key],
  ).length;
  const id = useId();
  function submit() {
    try {
      const query = filterQuery(draft, maxDays);
      onApply(query);
      setApplied(query);
      setOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "请检查筛选条件");
    }
  }
  function reset() {
    setDraft(defaults);
    setApplied(defaults);
    onApply(defaults);
    setOpen(false);
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <IconAction
            label="筛选条件"
            icon={SlidersHorizontal}
            variant={appliedCount ? "secondary" : "ghost"}
          />
        </SheetTrigger>
        <SheetContent
          className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
          {...(maxDays ? {} : { "aria-describedby": undefined })}
        >
          <SheetHeader>
            <SheetTitle>筛选条件</SheetTitle>
            {maxDays && (
              <SheetDescription>最多{maxDays}天，上海时间</SheetDescription>
            )}
          </SheetHeader>
          <form
            className="flex min-w-0 flex-col gap-5 px-4 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <FieldGroup className="grid gap-3 md:grid-cols-2">
              {fields.map((f) => (
                <Field key={f.key}>
                  <FieldLabel htmlFor={`${id}-${f.key}`}>{f.label}</FieldLabel>
                  {f.options ? (
                    <NativeSelect
                      id={`${id}-${f.key}`}
                      value={draft[f.key] ?? ""}
                      onChange={(e) =>
                        setDraft({ ...draft, [f.key]: e.target.value })
                      }
                    >
                      {f.options.map(([value, label]) => (
                        <NativeSelectOption value={value} key={value}>
                          {label}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  ) : (
                    <Input
                      id={`${id}-${f.key}`}
                      type={f.type ?? "text"}
                      value={draft[f.key] ?? ""}
                      onChange={(e) =>
                        setDraft({ ...draft, [f.key]: e.target.value })
                      }
                    />
                  )}
                </Field>
              ))}
            </FieldGroup>
            <div className="flex gap-2">
              <Button type="submit" variant="secondary">
                筛选
              </Button>
              <Button type="button" variant="ghost" onClick={reset}>
                重置筛选
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>
      {appliedCount ? (
        <span className="sr-only">已应用 {appliedCount} 项条件</span>
      ) : null}
      {appliedCount ? (
        <IconAction label="重置筛选" icon={FunnelX} onClick={reset} />
      ) : null}
    </div>
  );
}
