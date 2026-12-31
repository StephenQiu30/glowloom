"use client";
import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { useRef, useState } from "react";
import { ArrowUpRight, Search, X } from "lucide-react";
import useSWR from "swr";
import { inspectGateway } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconAction } from "@/components/ui/icon-action";
import { trafficHref, uuidPattern } from "./navigation";
import {
  count,
  stamp,
  short,
  Identifier,
  originNames,
  label,
  Retry,
  ValueList,
} from "./presentation";
import { trafficClass } from "./protection";

const advice: Record<string, string> = {
  limited: "入口超限，先检查当前窗口和应用限额。",
  unauthorized: "请核对凭据有效期、授权和撤销记录。",
  forbidden: "请核对调用服务、操作与权限范围。",
  draining: "该实例处于排空状态，请检查可接流量的实例。",
  invalid_request: "请核对请求内容和幂等键。",
  unavailable: "请检查共享计数和授权依赖的探活结果。",
};

function Arrival({
  event: a,
  inspect,
  data,
  detailed,
}: {
  event: API.GatewayArrival;
  inspect: (id: string) => void;
  data: API.GatewayInspection;
  detailed: boolean;
}) {
  const order = a.clientRequestId
    ? data.dispatches?.find((d) =>
        [d.id, d.requestId, d.freezeId].includes(a.clientRequestId),
      )
    : undefined;
  const request =
    order?.freezeId ??
    (a.callerService === "integration" ? a.clientRequestId : undefined);
  const rejected = advice[a.outcome ?? ""];
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span>
          {originNames[a.callerService ?? ""] ?? "未知来源"}{" "}
          {short(a.integrationId ?? a.id)}
        </span>
        <span className="tabular-nums">{stamp(a.createdAt, detailed)}</span>
      </div>
      <Typeset variant="caption" className="wrap-anywhere">
        {a.operation} · {label(a.outcome)} · {a.httpStatus ?? "待完成"}
      </Typeset>
      {a.applicationId ? (
        <Typeset className="text-xs wrap-anywhere">
          应用 {short(a.applicationId)} · {trafficClass(a.trafficClass)} ·{" "}
          {count(a.effectiveRpm)} 次/分
        </Typeset>
      ) : null}
      {a.retryAfterSeconds ? (
        <Typeset className="text-xs">
          拒绝时建议等待 {count(a.retryAfterSeconds)} 秒
        </Typeset>
      ) : null}
      {detailed ? (
        <>
          <ValueList
            items={[
              ["入口", <Identifier key="id" name="入口号" value={a.id} />],
              ["接入实例", a.instance],
              ...(a.integrationId
                ? [["授权", a.integrationId] as [string, string]]
                : []),
              ...(a.applicationId
                ? [["应用", a.applicationId] as [string, string]]
                : []),
              ["完成时间", stamp(a.finishedAt, true)],
              [
                "关联单尝试",
                rejected
                  ? "0 · 准入前拒绝"
                  : order
                    ? count(order.attempts?.length)
                    : "未关联到派发记录",
              ],
            ]}
          />
          {rejected ? (
            <Typeset variant="caption">{rejected}</Typeset>
          ) : order ? (
            <Typeset variant="caption">
              同一订单可能多次到达。尝试数按关联订单统计，重放不会重复购买。
            </Typeset>
          ) : null}
        </>
      ) : (
        <Button
          variant="link"
          className="mr-3 h-auto px-0 text-xs"
          onClick={() => a.id && inspect(a.id)}
        >
          入口 {short(a.id)}
        </Button>
      )}
      {request ? (
        <Button variant="link" className="h-auto px-0" asChild>
          <Link href={trafficHref({ request_id: request })}>
            查看请求 {short(request)}
            <ArrowUpRight />
          </Link>
        </Button>
      ) : null}
    </li>
  );
}

export function Arrivals({
  data,
  actorID,
}: {
  data: API.GatewayInspection;
  actorID: string;
}) {
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const detail = useSWR(
    selected
      ? ["gateway-arrival", actorID, getSessionGeneration(), selected]
      : null,
    () => inspectGateway({ request_id: selected }),
    { revalidateOnFocus: false },
  );
  function choose(id: string) {
    setSelected(id);
    setInput(id);
    form.current?.scrollIntoView?.({ block: "nearest" });
    if (id && id === selected) void detail.mutate();
  }
  const current = selected ? detail.data : data;
  const invalid = !!input.trim() && !uuidPattern.test(input.trim());
  return (
    <div className="space-y-2">
      <Typeset variant="caption">
        查询 X-Gateway-Ingress-Id
        可核对准入前拒绝。一次业务请求可能有多个入口事件，最多展示 50 条。
      </Typeset>
      <form
        className="flex gap-1"
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) choose(input.trim().toLowerCase());
        }}
      >
        <Input
          aria-label="入口号或请求号"
          placeholder="入口号或请求号"
          autoComplete="off"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={80}
          aria-invalid={invalid}
        />
        <IconAction
          icon={Search}
          type="submit"
          label="查找入口事件"
          disabled={invalid || !input.trim() || detail.isValidating}
        />
        {selected || input ? (
          <IconAction
            icon={X}
            label="清除入口筛选"
            type="button"
            onClick={() => choose("")}
          />
        ) : null}
      </form>
      {invalid ? (
        <Typeset role="alert" className="text-xs text-destructive">
          请使用完整 UUID。
        </Typeset>
      ) : null}
      {selected ? (
        <Typeset role="status" className="text-xs wrap-anywhere">
          查询 {selected}
        </Typeset>
      ) : null}
      {selected && detail.error ? (
        <Retry action={() => void detail.mutate()} title="入口记录读取失败" />
      ) : selected && detail.isLoading ? (
        <Typeset role="status">正在读取入口记录…</Typeset>
      ) : current?.journalAvailable === false ? (
        <Typeset role="alert">执行库证据暂不可用。</Typeset>
      ) : current?.recent?.length ? (
        <ol className="divide-y">
          {current.recent.map((a) => (
            <Arrival
              key={a.id}
              data={current}
              event={a}
              inspect={choose}
              detailed={!!selected}
            />
          ))}
        </ol>
      ) : (
        <Typeset variant="muted">
          {selected ? "未找到匹配的入口事件。" : "窗口内暂无入口事件。"}
        </Typeset>
      )}
    </div>
  );
}
