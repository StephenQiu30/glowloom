"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { createRoutingGroup, updateRoutingGroup } from "@/api/aiGateway";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ModelName } from "./presentation";

export const strategies = {
  capacity: "可用资源优先",
  priority: "优先级顺序",
  weighted: "加权分配",
};
export function membersOf(g: API.RoutingGroup, services: API.GatewayService[]) {
  const pattern = g.pattern?.trim().toLowerCase();
  return pattern
    ? services.filter((s) => s.code?.toLowerCase().includes(pattern))
    : (g.members?.map(
        (m) =>
          services.find((s) => s.model_id === m.model_id) ?? {
            model_id: m.model_id,
            code: "已失效 · " + m.model_id?.slice(0, 8),
          },
      ) ?? []);
}
export function GroupEditor({
  initial,
  services,
  close,
  saved,
}: {
  initial: API.RoutingGroup;
  services: API.GatewayService[];
  close: () => void;
  saved: () => void;
}) {
  const [g, set] = useState<API.RoutingGroup>({
    name: "",
    code: "group/",
    strategy: "capacity",
    enabled: true,
    members: [],
    pattern: "",
    ...initial,
  });
  const [auto, setAuto] = useState(!!initial.pattern);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editing = !!initial.code;
  const members = g.members ?? [];
  const available = [
    ...services,
    ...membersOf({ ...g, pattern: "" }, services).filter(
      (s) => !services.some((a) => a.model_id === s.model_id),
    ),
  ];
  const preview = membersOf(g, services);
  function change(m: API.RoutingTarget, patch: API.RoutingTarget) {
    set({
      ...g,
      members: members.map((t) => (t === m ? { ...t, ...patch } : t)),
    });
  }
  async function save() {
    setBusy(true);
    setError("");
    try {
      await (editing ? updateRoutingGroup : createRoutingGroup)({
        ...g,
        name: g.name?.trim(),
        members: auto ? [] : members,
        pattern: auto ? g.pattern?.trim() : "",
      });
      saved();
    } catch {
      setError("保存失败，请检查组标识是否重复、成员是否仍有效。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="grid-rows-[auto_minmax(0,1fr)] overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="px-5 pt-5 pr-12">
          <DialogTitle>{editing ? "编辑路由组" : "新建路由组"}</DialogTitle>
          <DialogDescription>
            SDK 使用组标识调用，按选中模型计费。仅匹配调用方已获授权的模型。
          </DialogDescription>
        </DialogHeader>
        <form
          className="min-h-0 min-w-0 space-y-5 overflow-y-auto overscroll-contain px-5 pb-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field>
            <FieldLabel htmlFor="rg-name">名称</FieldLabel>
            <Input
              id="rg-name"
              required
              maxLength={64}
              value={g.name}
              onChange={(e) => set({ ...g, name: e.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="rg-code">组标识</FieldLabel>
            <Input
              id="rg-code"
              required
              disabled={editing}
              pattern={"group/[a-z0-9][a-z0-9_\\-]{0,47}"}
              title="group/ 后填写小写字母、数字、下划线或短横线"
              value={g.code}
              onChange={(e) => set({ ...g, code: e.target.value })}
            />
          </Field>
          <div className="flex items-center justify-between">
            <FieldLabel htmlFor="rg-enabled">启用</FieldLabel>
            <Switch
              id="rg-enabled"
              checked={g.enabled}
              onCheckedChange={(enabled) => set({ ...g, enabled })}
            />
          </div>
          <div className="flex items-center justify-between">
            <FieldLabel htmlFor="rg-strategy">调度策略</FieldLabel>
            <NativeSelect
              id="rg-strategy"
              value={g.strategy}
              onChange={(e) => set({ ...g, strategy: e.target.value })}
            >
              {Object.entries(strategies).map(([id, name]) => (
                <NativeSelectOption key={id} value={id}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="flex items-center justify-between">
            <FieldLabel htmlFor="rg-auto">自动成组</FieldLabel>
            <Switch id="rg-auto" checked={auto} onCheckedChange={setAuto} />
          </div>
          {auto ? (
            <Field>
              <FieldLabel htmlFor="rg-pattern">模型标识包含</FieldLabel>
              <Input
                id="rg-pattern"
                required
                placeholder="例如 flash"
                value={g.pattern}
                onChange={(e) => set({ ...g, pattern: e.target.value })}
              />
              <Typeset variant="muted">
                新模型匹配时自动加入 · 当前匹配{" "}
                {g.pattern?.trim() ? preview.length : 0} 个
              </Typeset>
            </Field>
          ) : (
            <Typeset variant="muted">
              已选 {members.length} / 32 · 优先级数字越小越先选，同级按
              {g.strategy === "capacity"
                ? "剩余并发 × 权重"
                : g.strategy === "priority"
                  ? "模型标识顺序"
                  : "权重"}
              分配。
            </Typeset>
          )}
          <ul className="divide-y">
            {(auto ? (g.pattern?.trim() ? preview : []) : available).map(
              (s) => {
                const m = members.find((t) => t.model_id === s.model_id);
                return (
                  <li className="py-3" key={s.model_id}>
                    <div className="flex items-center gap-3">
                      {!auto && (
                        <Checkbox
                          aria-label={"选择 " + s.code}
                          checked={!!m}
                          disabled={!m && members.length >= 32}
                          onCheckedChange={(on) =>
                            set({
                              ...g,
                              members: on
                                ? [
                                    ...members,
                                    {
                                      model_id: s.model_id,
                                      priority:
                                        g.strategy === "priority"
                                          ? members.length
                                          : 0,
                                      weight: 100,
                                    },
                                  ]
                                : members.filter((t) => t !== m),
                            })
                          }
                        />
                      )}
                      <ModelName
                        code={s.code}
                        caption={!s.enabled ? "已停用" : s.name}
                      />
                    </div>
                    {!auto && m && (
                      <div className="mt-2 grid gap-4 pl-7 sm:grid-cols-2">
                        {(["priority", "weight"] as const)
                          .filter(
                            (k) => k !== "weight" || g.strategy !== "priority",
                          )
                          .map((k) => (
                            <Field key={k} orientation="horizontal">
                              <FieldLabel
                                className="shrink-0 whitespace-nowrap"
                                htmlFor={k + s.model_id}
                              >
                                {k === "weight" ? "权重" : "优先级"}
                              </FieldLabel>
                              <Input
                                id={k + s.model_id}
                                type="number"
                                required
                                min={k === "weight" ? 1 : 0}
                                max={k === "weight" ? 1000 : 10000}
                                value={m[k] ?? ""}
                                onChange={(e) =>
                                  change(m, {
                                    [k]:
                                      e.target.value === ""
                                        ? undefined
                                        : Number(e.target.value),
                                  })
                                }
                              />
                            </Field>
                          ))}
                      </div>
                    )}
                  </li>
                );
              },
            )}
          </ul>
          {error && (
            <Typeset variant="body" role="alert" className="text-destructive">
              {error}
            </Typeset>
          )}
          <Button
            type="submit"
            disabled={
              busy ||
              !g.name?.trim() ||
              (auto ? !g.pattern?.trim() : !members.length)
            }
          >
            保存路由组
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
