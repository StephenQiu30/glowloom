"use client";

import { useId } from "react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { teamStatusLabel } from "./team-labels";

export type MemberFilters = Pick<
  API.DirectoryExportFilter,
  "role" | "status" | "from" | "to"
>;

export function MemberFilterPanel({
  admin,
  value,
  onApply,
}: {
  admin: boolean;
  value: MemberFilters;
  onApply: (value: MemberFilters) => void;
}) {
  const id = useId();

  return (
    <form
      aria-label="筛选成员"
      key={JSON.stringify(value)}
      className="flex min-w-0 grow basis-80 flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const fields: MemberFilters = {
          role: String(data.get("role") || ""),
        };
        if (admin) {
          fields.status = String(data.get("status") || "");
          fields.from = String(data.get("from") || "");
          fields.to = String(data.get("to") || "");
        }
        if (
          fields.from &&
          fields.to &&
          new Date(fields.from) >= new Date(fields.to)
        ) {
          const end = form.elements.namedItem("to") as HTMLInputElement;
          end.setCustomValidity("结束时间必须晚于开始时间。");
          end.reportValidity();
          return;
        }
        onApply(fields);
      }}
    >
      <FieldGroup className="grid min-w-0 grow basis-80 grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
        <Field className="gap-1">
          <FieldLabel
            htmlFor={id + "-role"}
            className="text-xs text-muted-foreground"
          >
            团队角色
          </FieldLabel>
          <NativeSelect
            id={id + "-role"}
            name="role"
            defaultValue={value.role || ""}
            className="w-full"
          >
            <NativeSelectOption value="">全部角色</NativeSelectOption>
            <NativeSelectOption value="team_owner">所有者</NativeSelectOption>
            <NativeSelectOption value="viewer">只读成员</NativeSelectOption>
            <NativeSelectOption value="member">普通成员</NativeSelectOption>
            <NativeSelectOption value="team_admin">
              团队管理员
            </NativeSelectOption>
          </NativeSelect>
        </Field>
        {admin && (
          <>
            <Field className="gap-1">
              <FieldLabel
                htmlFor={id + "-status"}
                className="text-xs text-muted-foreground"
              >
                成员状态
              </FieldLabel>
              <NativeSelect
                id={id + "-status"}
                name="status"
                defaultValue={value.status || ""}
                className="w-full"
              >
                <NativeSelectOption value="">全部状态</NativeSelectOption>
                {["active", "suspended", "removed"].map((status) => (
                  <NativeSelectOption key={status} value={status}>
                    {teamStatusLabel(status)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <div
              className="contents"
              onInput={(event) => {
                event.currentTarget
                  .querySelector<HTMLInputElement>('input[name="to"]')
                  ?.setCustomValidity("");
              }}
            >
              <Field className="min-w-0 gap-1">
                <FieldLabel
                  htmlFor={id + "-from"}
                  className="text-xs text-muted-foreground"
                >
                  加入时间起
                </FieldLabel>
                <Input
                  id={id + "-from"}
                  name="from"
                  type="datetime-local"
                  defaultValue={value.from}
                />
              </Field>
              <Field className="min-w-0 gap-1">
                <FieldLabel
                  htmlFor={id + "-to"}
                  className="text-xs text-muted-foreground"
                >
                  加入时间止（不含）
                </FieldLabel>
                <Input
                  id={id + "-to"}
                  name="to"
                  type="datetime-local"
                  defaultValue={value.to}
                />
              </Field>
            </div>
          </>
        )}
      </FieldGroup>
      <ButtonGroup aria-label="筛选操作">
        <Button type="submit" variant="outline">
          应用筛选
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={(event) => {
            event.currentTarget.form?.reset();
            event.currentTarget.form
              ?.querySelector<HTMLInputElement>("input[name=to]")
              ?.setCustomValidity("");
            onApply({});
          }}
        >
          重置筛选
        </Button>
      </ButtonGroup>
    </form>
  );
}
