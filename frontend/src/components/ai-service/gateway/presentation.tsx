"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState, type ReactNode } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { IconAction } from "@/components/ui/icon-action";
import { RequestError } from "@/lib/request";
import { modelBrand, ProviderLogo } from "@/components/providers/provider-logo";

export function stamp(value?: string, full = false) {
  if (!value) return "—";
  const at = new Date(value);
  if (!Number.isFinite(at.valueOf())) return "—";
  return at.toLocaleString("zh-CN", {
    ...(full
      ? ({ year: "numeric", month: "2-digit", day: "2-digit" } as const)
      : {}),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai",
  });
}
export function short(value?: string) {
  return value ? value.slice(0, 8) : "—";
}
export function count(value?: number | null) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}
export function duration(value?: number) {
  if (value == null || !Number.isFinite(value) || value < 0) return "—";
  return value < 1000
    ? Math.round(value) + " ms"
    : (value / 1000).toFixed(2) + " 秒";
}
export const modelNames: Record<string, string> = {
  chat: "对话",
  embedding: "向量",
  image: "图像",
  video: "视频",
  audio: "音频",
  "text.generate": "文本生成",
};
export const originNames: Record<string, string> = {
  agent_gateway: "Agent",
  agent: "Agent",
  sdk: "SDK",
  integration: "登记应用",
  backend: "业务服务",
  unverified: "未认证",
  canvas: "画布",
  studio: "工作室",
  onboarding: "接入核验",
  media: "媒体任务",
};
const labels: Record<string, string> = {
  ready: "待发送",
  reconciled: "已核对",
  failed_pre_send: "发送前失败",
  settled: "已结算",
  released: "已释放",
  unknown: "待核对",
  sending: "发送中",
  received: "已获回执",
  pending: "处理中",
  failed: "失败",
  succeeded: "完成",
  not_sent: "未发送",
  rejected: "明确拒绝",
  cancelled: "已取消",
  admitted: "已准入",
  unauthorized: "未认证",
  limited: "已限流",
  forbidden: "无权限",
  draining: "排空中",
  unavailable: "不可用",
  invalid_request: "请求无效",
  reconciliation_required: "待对账",
  prepared: "准备中",
  dispatching: "转发中",
  active: "授权中",
  revoked: "已撤销",
  expired: "已过期",
  retired: "服务不可用",
  exhausted: "预算已用尽",
  closed: "正常",
  open: "熔断中",
  half_open: "半开试探",
  "half-open": "半开试探",
  halfOpen: "半开试探",
};
export function label(value?: string) {
  return value ? (labels[value] ?? value) : "—";
}
export function Status({ value }: { value?: string }) {
  const problem = [
    "failed",
    "limited",
    "unknown",
    "unavailable",
    "open",
    "reconciliation_required",
    "rejected",
  ].includes(value ?? "");
  return (
    <Badge variant={problem ? "destructive" : "outline"}>{label(value)}</Badge>
  );
}
export function strategy(value?: string) {
  return value === "capacity"
    ? "可用资源优先"
    : value === "priority"
      ? "优先级顺序"
      : "—";
}
export function ValueList({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-5 gap-y-2 text-sm">
      {items.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="min-w-0 wrap-anywhere tabular-nums">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-3 gap-x-3 gap-y-3 border-b py-4 sm:flex sm:flex-wrap sm:gap-x-8">
      {items.map(([term, value]) => (
        <div key={term} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{term}</dt>
          <dd className="mt-1 text-base font-medium wrap-anywhere tabular-nums sm:text-lg">
            {value ?? "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}
export function Identifier({ value, name }: { value?: string; name: string }) {
  const [copied, setCopied] = useState("");
  if (!value) return <>—</>;
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <Typeset as="code" className="min-w-0 text-xs wrap-anywhere select-all">
        {value}
      </Typeset>
      <IconAction
        icon={copied === value ? Check : Copy}
        label={"复制" + name}
        onClick={() =>
          void navigator.clipboard.writeText(value).then(
            () => setCopied(value),
            () => toast.error("未能复制，请选中内容后复制。"),
          )
        }
      />
    </span>
  );
}
export function ModelName({
  displayName,
  code,
  caption,
}: {
  code?: string;
  displayName?: string;
  caption?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <ProviderLogo iconOnly adapterKey={modelBrand(code)} />
      <div className="min-w-0">
        <Typeset as="div" className="truncate font-medium" title={code}>
          {displayName || code || "未记录型号"}
        </Typeset>
        {caption ? (
          <Typeset as="div" variant="caption" className="truncate">
            {caption}
          </Typeset>
        ) : null}
      </div>
    </div>
  );
}
export function Retry({
  title,
  action,
}: {
  title: string;
  action: () => void;
}) {
  return (
    <ContentState
      state="error"
      title={title}
      actions={
        <Button variant="outline" onClick={action}>
          <RefreshCw />
          重试
        </Button>
      }
    />
  );
}
export function errorMessage(error: unknown, fallback: string) {
  if (error instanceof RequestError) {
    switch (error.status) {
      case 400:
        return "请核对输入内容、服务和成员范围。";
      case 401:
      case 403:
        return "当前身份没有操作权限，请重新核对账号和创作空间。";
      case 409:
        return "服务或成员信息已变化，请刷新后核对。";
      case 422:
        return "上游未确认该型号，请先核对账号权限。";
      case 429:
        return "请求过于频繁，请稍后再试。";
      case 503:
        return "网关或依赖暂不可用，请查看服务状态。";
    }
  }
  return fallback;
}
export const binding: Record<string, string> = {
  slots: "并发余量",
  rpm: "分钟额度",
  tokens: "令牌余量",
  budget: "预算余量",
  health: "健康状态",
  quota_unavailable: "共享额度未确认",
  cooldown: "冷却中",
  already_tried: "本次已尝试",
  capacity_changed: "容量已变化",
  circuit_open: "熔断中",
};
export function Decision({
  data,
  names,
}: {
  data: API.GatewayDecision;
  names?: Map<string, string>;
}) {
  const entries = [...(data.entries ?? [])].sort((a, b) => rank(a) - rank(b));
  function rank(e: API.GatewayRouteEntry) {
    const at = data.order?.indexOf(e.member ?? "") ?? -1;
    return at < 0 ? Infinity : at;
  }
  return (
    <ol className="divide-y text-sm">
      {entries.map((e) => {
        const order = rank(e);
        const tag =
          e.status === "selected"
            ? "已选中"
            : e.status === "standby"
              ? "备用"
              : e.status === "excluded"
                ? "排除"
                : order === 0
                  ? "预选首位"
                  : "候选";
        return (
          <li key={e.member} className="space-y-1 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Typeset as="span" className="font-medium wrap-anywhere">
                {names?.get(e.member ?? "") ?? "成员 " + short(e.member)}
              </Typeset>
              <Typeset as="span" className="text-xs tabular-nums">
                {tag} ·{" "}
                {e.share == null ? "—" : (e.share * 100).toFixed(1) + "%"}
              </Typeset>
            </div>
            <Typeset as="div" variant="caption">
              优先级 {e.priority ?? "—"} · 额度组 {short(e.group)} · 空闲{" "}
              {count(e.freeSlots)} · 分钟余量 {count(e.remainingRequests)}
            </Typeset>
            <Typeset className="text-xs">
              {e.status === "excluded" ? "排除原因" : "当前约束"}为
              {binding[e.binding ?? ""] ?? "未知"}
              {e.capacity != null
                ? "，预计可承接 " + count(e.capacity) + " 次/分"
                : ""}
            </Typeset>
          </li>
        );
      })}
    </ol>
  );
}
