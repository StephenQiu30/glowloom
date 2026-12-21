"use client";
import { cn } from "cn";
import styles from "@/components/teams/team-controls.module.css";

import { useId } from "react";
import { PageToolPanel } from "@/components/layout/page-tool-panel";
import { Button } from "@/components/ui/button";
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
  const count = Object.values(value).filter(Boolean).length;
  return (
    <>
      {count > 0 && (
        <span className="sr-only" id={id + "-applied"}>
          已应用 {count} 项筛选
        </span>
      )}
      <PageToolPanel
        label="筛选成员"
        active={count > 0}
        inlineWithoutHeader={false}
        triggerDescription={count ? id + "-applied" : undefined}
      >
        {(close) => (
          <form
            className={cn("flex flex-col gap-6", styles.controls)}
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
              close();
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={id + "-role"}>团队角色</FieldLabel>
                <NativeSelect
                  id={id + "-role"}
                  name="role"
                  defaultValue={value.role || ""}
                  className="w-full"
                >
                  <NativeSelectOption value="">全部角色</NativeSelectOption>
                  <NativeSelectOption value="team_owner">
                    所有者
                  </NativeSelectOption>
                  <NativeSelectOption value="viewer">
                    只读成员
                  </NativeSelectOption>
                  <NativeSelectOption value="member">
                    普通成员
                  </NativeSelectOption>
                  <NativeSelectOption value="team_admin">
                    团队管理员
                  </NativeSelectOption>
                </NativeSelect>
              </Field>
              {admin && (
                <>
                  <Field>
                    <FieldLabel htmlFor={id + "-status"}>成员状态</FieldLabel>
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
                    className="grid min-w-0 gap-4 sm:grid-cols-2"
                    onInput={(event) => {
                      event.currentTarget
                        .querySelector<HTMLInputElement>('input[name="to"]')
                        ?.setCustomValidity("");
                    }}
                  >
                    <Field className="min-w-0">
                      <FieldLabel htmlFor={id + "-from"}>加入时间起</FieldLabel>
                      <Input
                        id={id + "-from"}
                        name="from"
                        type="datetime-local"
                        defaultValue={value.from}
                      />
                    </Field>
                    <Field className="min-w-0">
                      <FieldLabel htmlFor={id + "-to"}>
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
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onApply({});
                  close();
                }}
              >
                重置筛选
              </Button>
              <Button type="submit">应用筛选</Button>
            </div>
          </form>
        )}
      </PageToolPanel>
    </>
  );
}
