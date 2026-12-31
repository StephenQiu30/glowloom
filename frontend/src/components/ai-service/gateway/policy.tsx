"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, useRef, useState } from "react";
import useSWR from "swr";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { ChevronDown, ArrowUpRight, RefreshCw } from "lucide-react";
import {
  getGatewayDirectory,
  previewGatewayPolicy,
  saveGatewayPolicy,
} from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { toast } from "@/components/feedback/notification";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { Decision, Retry, stamp, count, errorMessage } from "./presentation";
import {
  type RouteSettings,
  currentSettings,
  validatePolicy,
  lineLabel,
  commandFor,
} from "./route-settings";
import { ReviewMember } from "./review-member";

export function GatewayPolicyEditor({
  actorID,
  serviceID,
  onSave,
}: {
  actorID: string;
  serviceID: string;
  onSave: () => void;
}) {
  const directory = useSWR(
    ["gateway-directory", actorID, getSessionGeneration(), serviceID],
    () => getGatewayDirectory({ id: serviceID }),
    { revalidateOnFocus: false },
  );
  const { data, error, mutate } = directory;
  if (error)
    return (
      <Retry
        title="无法读取路由设置，请刷新服务目录"
        action={() => {
          void mutate();
          onSave();
        }}
      />
    );
  if (!data?.service) return <Spinner aria-label="正在获取成员和策略" />;
  return (
    <Editor
      key={serviceID}
      service={data.service}
      directory={data}
      refresh={() => mutate()}
      onSave={onSave}
    />
  );
}
function Editor({
  service: s,
  directory,
  refresh,
  onSave,
}: {
  service: API.GatewayService;
  directory: API.GatewayDirectory;
  refresh: () => Promise<API.GatewayDirectory | undefined>;
  onSave: () => void;
}) {
  const id = useId();
  const reviewed = directory.reviewed ?? [];
  const [settings, setSettings] = useState(() => currentSettings(directory));
  const [preview, setPreview] = useState<API.GatewayDecision>();
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState<"preview" | "save">();
  const lock = useRef(false);
  const invalid = validatePolicy(settings, reviewed);
  const names = new Map(
    reviewed.map((m) => [m.member_id ?? "", lineLabel(m, reviewed, s.code)]),
  );
  const initial = currentSettings(directory);
  const removed = initial.members.filter(
    (m) => !settings.members.some((d) => d.member_id === m.member_id),
  );
  const added = settings.members.filter(
    (m) => !initial.members.some((d) => d.member_id === m.member_id),
  );
  function editSettings(changes: Partial<RouteSettings>) {
    if (lock.current) return;
    setSettings({ ...settings, ...changes });
    setPreview(undefined);
    setProblem("");
  }
  function update(id: string, change: Partial<API.GatewayMember>) {
    editSettings({
      members: settings.members.map((m) =>
        m.member_id === id ? { ...m, ...change } : m,
      ),
    });
  }
  async function submit(mode: "preview" | "save") {
    if (lock.current || invalid) return;
    lock.current = true;
    setPending(mode);
    setProblem("");
    setPreview(undefined);
    try {
      const command = commandFor(settings, s);
      if (mode === "preview") {
        setPreview(await previewGatewayPolicy(command));
        return;
      }
      await saveGatewayPolicy(command);
      toast.success("已保存路由设置");
      onSave();
      const latest = await refresh();
      if (latest) setSettings(currentSettings(latest));
    } catch (error) {
      setProblem(
        errorMessage(
          error,
          mode === "preview"
            ? "无法试算，请检查成员有效期与共享额度。"
            : "无法确认保存结果，请刷新后核对路由设置。",
        ),
      );
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }
  const multiple = settings.members.length > 1;
  const blocked = Boolean(pending);
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 text-sm">
        <Typeset as="h3" className="font-medium">
          可选线路{reviewed.length > 1 && " · 已选 " + settings.members.length}
        </Typeset>{" "}
        <div className="flex">
          <IconAction
            label="管理渠道与凭据"
            href="/admin/ai-gateway/channels"
            icon={ArrowUpRight}
          />
          <IconAction
            label="刷新成员和策略"
            icon={RefreshCw}
            disabled={blocked}
            onClick={() => {
              setPreview(undefined);
              void refresh().then((latest) => {
                if (latest) setSettings(currentSettings(latest));
              });
              onSave();
            }}
          />
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit("save");
        }}
        className="space-y-4"
      >
        <section className="space-y-2">
          <ul className="divide-y">
            {reviewed.map((m) => {
              const key = m.member_id ?? "";
              const choice = settings.members.find((p) => p.member_id === key);
              const field = id + key;
              return (
                <li key={key} className="space-y-2 py-3">
                  <Field orientation="horizontal">
                    <Checkbox
                      id={field}
                      checked={Boolean(choice)}
                      disabled={
                        blocked ||
                        (!choice &&
                          (!m.eligible || settings.members.length >= 32))
                      }
                      onCheckedChange={(v) =>
                        editSettings({
                          members:
                            v === true
                              ? [
                                  ...settings.members,
                                  {
                                    member_id: key,
                                    priority: 0,
                                    preference: 100,
                                  },
                                ]
                              : settings.members.filter(
                                  (p) => p.member_id !== key,
                                ),
                        })
                      }
                    />
                    <FieldLabel
                      htmlFor={field}
                      className="min-w-0 wrap-anywhere"
                    >
                      {names.get(key)}
                    </FieldLabel>
                  </Field>
                  {!m.eligible ? (
                    <Typeset variant="body" className="text-destructive">
                      已失效
                    </Typeset>
                  ) : null}
                  <Collapsible
                    className="text-sm"
                    key={choice && multiple ? "multi" : "single"}
                    defaultOpen={Boolean(choice && multiple)}
                  >
                    <CollapsibleTrigger
                      type="button"
                      className="group flex items-center gap-1 text-muted-foreground hover:text-foreground"
                    >
                      {choice && multiple ? "分配设置" : "线路详情"}
                      <ChevronDown className="size-4 group-data-[state=open]:rotate-180" />
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-2 space-y-2">
                      <Typeset variant="caption">
                        {[
                          m.max_concurrency != null &&
                            "并发 " + count(m.max_concurrency),
                          m.rpm_limit != null &&
                            "每分钟 " + count(m.rpm_limit) + " 次",
                          m.expires_at && "有效至 " + stamp(m.expires_at, true),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Typeset>
                      {choice ? (
                        <div className="grid grid-cols-2 gap-3">
                          <Field>
                            <FieldLabel htmlFor={field + "priority"}>
                              优先级
                            </FieldLabel>
                            <Input
                              id={field + "priority"}
                              type="number"
                              min={0}
                              max={10000}
                              required
                              value={choice.priority ?? ""}
                              onChange={(e) =>
                                update(key, {
                                  priority:
                                    e.target.value === ""
                                      ? undefined
                                      : e.target.valueAsNumber,
                                })
                              }
                              disabled={blocked}
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor={field + "preference"}>
                              权重
                            </FieldLabel>
                            <Input
                              id={field + "preference"}
                              type="number"
                              min={1}
                              max={1000}
                              required
                              value={choice.preference ?? ""}
                              onChange={(e) =>
                                update(key, {
                                  preference:
                                    e.target.value === ""
                                      ? undefined
                                      : e.target.valueAsNumber,
                                })
                              }
                              disabled={blocked}
                            />
                          </Field>
                        </div>
                      ) : null}
                    </CollapsibleContent>
                  </Collapsible>
                </li>
              );
            })}
            {settings.members
              .filter((m) => !names.has(m.member_id ?? ""))
              .map((m) => (
                <li key={m.member_id}>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      editSettings({
                        members: settings.members.filter((e) => e !== m),
                      })
                    }
                  >
                    移除失效线路
                  </Button>
                </li>
              ))}
          </ul>
          {invalid ? (
            <Typeset variant="muted" role="status">
              {invalid}
            </Typeset>
          ) : null}
        </section>
        {(multiple || settings.maxAttempts > 1) && (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={id + "strategy"}>分配方式</FieldLabel>
              <NativeSelect
                id={id + "strategy"}
                value={settings.strategy}
                onChange={(e) => editSettings({ strategy: e.target.value })}
                disabled={blocked}
              >
                <NativeSelectOption value="capacity">
                  可用资源优先
                </NativeSelectOption>
                <NativeSelectOption value="priority">
                  优先级与权重
                </NativeSelectOption>
              </NativeSelect>
              <FieldDescription>
                优先级数字越小越先用。同级
                {settings.strategy === "capacity"
                  ? "按可用容量和权重分配。"
                  : "按权重分配。"}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={id + "attempts"}>故障切换</FieldLabel>
              <NativeSelect
                id={id + "attempts"}
                value={settings.maxAttempts}
                onChange={(e) =>
                  editSettings({ maxAttempts: Number(e.target.value) })
                }
                disabled={blocked}
              >
                <NativeSelectOption value={1}>关闭</NativeSelectOption>
                <NativeSelectOption value={2}>
                  失败时换一条线路再试一次
                </NativeSelectOption>
              </NativeSelect>
              {settings.maxAttempts > 1 && (
                <FieldDescription>
                  仅在请求未发出，或对方明确拒绝且未计费时切换。
                </FieldDescription>
              )}
            </Field>
          </FieldGroup>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!!invalid || blocked}
            onClick={() => void submit("preview")}
          >
            {pending === "preview" ? "正在试算" : "试算分配"}
          </Button>
          <Button type="submit" disabled={!!invalid || blocked}>
            {pending === "save" ? "正在保存" : "保存路由"}
          </Button>
        </div>
        {preview ? (
          <section className="space-y-3 border-t pt-4">
            <Typeset as="h3" className="font-medium">
              分配试算 · {stamp(preview.observedAt)}
            </Typeset>
            <Typeset variant="muted">
              加入 {added.length}，移除 {removed.length}
              。试算不占用额度，实际分配取决于请求到达时的可用资源。
            </Typeset>
            {removed.map((m) => (
              <Typeset
                variant="body"
                key={m.member_id}
                className="wrap-anywhere"
              >
                停止新分配 · {names.get(m.member_id ?? "") ?? "失效线路"}
              </Typeset>
            ))}
            <Decision data={preview} names={names} />
            {!preview.order?.length ? (
              <Typeset variant="body" className="text-destructive">
                没有可承接的新线路，请先检查额度和熔断状态。
              </Typeset>
            ) : null}
          </section>
        ) : null}
        {problem ? (
          <Typeset variant="body" role="alert" className="text-destructive">
            {problem}
          </Typeset>
        ) : null}
      </form>
      <ReviewMember
        directory={directory}
        refresh={async () => {
          setPreview(undefined);
          await refresh();
        }}
        disabled={blocked}
      />
    </div>
  );
}
