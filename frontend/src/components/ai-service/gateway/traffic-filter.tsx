"use client";

import { Typeset } from "@/components/ui/typeset";
import { type FormEvent, useId, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { validField, type TrafficQuery } from "./navigation";

const fields = [
  ["request_id", "请求 ID"],
  ["actor_id", "主体 ID"],
  ["project_id", "项目 ID"],
  ["grant_id", "授权 ID"],
  ["channel_id", "渠道 ID"],
  ["run_id", "运行 ID"],
  ["scope_id", "空间 ID"],
] as const;

export function AdvancedFilters({
  filters,
  onApply,
}: {
  filters: TrafficQuery;
  onApply: (f: TrafficQuery) => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = new FormData(e.currentTarget);
    const next = { ...filters };
    for (const [field, name] of fields) {
      const value = String(input.get(field) ?? "").trim();
      if (!value) delete next[field];
      else if (!validField(field, value)) {
        setError("请核对" + name + "，需填写有效的 UUID。");
        return;
      } else next[field] = value;
    }
    setOpen(false);
    onApply(next);
  }
  return (
    <PageToolPanel
      label="按主体与链路筛选"
      icon={SlidersHorizontal}
      open={open}
      onOpenChange={(v) => {
        setError("");
        setOpen(v);
      }}
    >
      <form className="space-y-4" onSubmit={apply}>
        <FieldGroup>
          {fields.map(([field, name]) => (
            <Field key={field}>
              <FieldLabel htmlFor={id + field}>{name}</FieldLabel>
              <Input
                id={id + field}
                name={field}
                maxLength={36}
                defaultValue={filters[field]}
                placeholder="UUID"
                autoComplete="off"
              />
            </Field>
          ))}
        </FieldGroup>
        {error ? (
          <Typeset variant="body" role="alert" className="text-destructive">
            {error}
          </Typeset>
        ) : null}
        <Button type="submit">应用筛选</Button>
      </form>
    </PageToolPanel>
  );
}
export function activeFilters(query: TrafficQuery) {
  return fields.flatMap(([k, name]) =>
    query[k] ? [name + " " + query[k]?.slice(0, 8)] : [],
  );
}
