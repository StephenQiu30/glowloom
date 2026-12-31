"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, useState } from "react";
import useSWR from "swr";
import { getGatewayProtection, saveGatewayProtection } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import { count, Identifier, Retry, errorMessage } from "./presentation";

export const trafficClass = (kind?: string) =>
  kind === "batch" ? "批量" : kind === "interactive" ? "交互" : "未确认";

export function ApplicationProtection({
  application,
  actor,
  refresh,
}: {
  application: string;
  actor: string;
  refresh: () => void;
}) {
  const policy = useSWR(
    ["gateway-protection", actor, getSessionGeneration(), application],
    () => getGatewayProtection({ id: application }),
    { revalidateOnFocus: false },
  );
  if (policy.error)
    return (
      <Retry title="读取应用保护策略失败" action={() => void policy.mutate()} />
    );
  if (!policy.data?.impact)
    return <Typeset role="status">正在读取应用限额…</Typeset>;
  return (
    <ProtectionEditor
      key={application}
      application={application}
      data={policy.data}
      refresh={async () => {
        refresh();
        await policy.mutate();
      }}
    />
  );
}

function ProtectionEditor({
  application,
  data,
  refresh,
}: {
  application: string;
  data: API.ConsumerProtection;
  refresh: () => Promise<void>;
}) {
  const id = useId();
  const { impact, capacity } = data;
  const max = data.caller_limit ?? 0;
  const total = capacity?.total ?? 0;
  const reserved = capacity?.reserved ?? 0;
  const [rpm, setRPM] = useState(String(impact?.rpm_limit || max || ""));
  const [kind, setKind] = useState(impact?.traffic_class ?? "interactive");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const enabled =
    data.available && max > 0 && total > reserved && reserved >= 0;
  const valid =
    enabled &&
    /^[1-9]\d*$/.test(rpm) &&
    +rpm <= max &&
    ["batch", "interactive"].includes(kind) &&
    !pending &&
    (impact?.rpm_limit !== +rpm || impact?.traffic_class !== kind);
  const effect =
    "同一空间内「" +
    impact?.name +
    "」的 " +
    count(impact?.active_grants) +
    " 份未过期、未撤销授权，涉及 " +
    count(impact?.services) +
    " 个服务。";
  async function save() {
    if (!valid) return;
    setPending(true);
    setProblem("");
    try {
      await saveGatewayProtection({
        application_id: application,
        rpm_limit: +rpm,
        traffic_class: kind,
      });
      toast.success("已保存流量设置");
      await refresh();
    } catch (error) {
      setProblem(errorMessage(error, "无法确认保存结果，请重新读取应用限额。"));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="space-y-4 border-t pt-4" aria-label="应用保护策略">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Typeset as="h3" className="font-medium">
          应用保护策略
        </Typeset>
        <Identifier value={application} name="应用 ID" />
      </div>
      <div className="space-y-1 text-sm">
        <Typeset>
          {impact?.rpm_limit
            ? trafficClass(impact.traffic_class) +
              " · " +
              count(impact.rpm_limit) +
              " 次/分"
            : "跟随网关上限 · 交互"}
        </Typeset>
        <Typeset variant="caption">
          {effect} 同名应用共用限额，各授权的积分预算独立。
        </Typeset>
      </div>
      {enabled ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor={id + "rpm"}>每分钟请求数</FieldLabel>
              <Input
                id={id + "rpm"}
                type="number"
                inputMode="numeric"
                min={1}
                max={max}
                step={1}
                required
                value={rpm}
                onChange={(e) => setRPM(e.target.value)}
              />
              <FieldDescription>上限 {count(max)} 次</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={id + "class"}>流量类别</FieldLabel>
              <NativeSelect
                id={id + "class"}
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <NativeSelectOption value="interactive">
                  交互
                </NativeSelectOption>
                <NativeSelectOption value="batch">批量</NativeSelectOption>
              </NativeSelect>
              <FieldDescription>
                {kind === "batch"
                  ? "批量共用 " + count(total - reserved) + " 个槽位"
                  : "交互预留 " + count(reserved) + " 个槽位"}
              </FieldDescription>
            </Field>
          </div>
          <FieldDescription>
            模型查询和对话分别跨实例计数，每个窗口 60
            秒。每个业务实例最多同时处理 {count(total)}{" "}
            个应用对话，达到上限时立即拒绝。
          </FieldDescription>
          {problem ? (
            <Typeset variant="body" role="alert" className="text-destructive">
              {problem}
            </Typeset>
          ) : null}
          <Button type="submit" disabled={!valid}>
            {pending ? "正在保存" : "保存流量设置"}
          </Button>
        </form>
      ) : (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 text-sm"
        >
          暂时无法确认网关上限，无法保存。
          <Button variant="outline" size="sm" onClick={() => void refresh()}>
            重新读取
          </Button>
        </div>
      )}
    </section>
  );
}
