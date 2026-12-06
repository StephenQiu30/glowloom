"use client";
import { IconAction } from "@/components/ui/icon-action";
import { type ReactNode } from "react";
import { RefreshCw, Copy, Info } from "lucide-react";
import { useSession } from "@/components/auth/session";
import { AdminHeading } from "@/components/governance/admin-layout";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/feedback/notification";
import "./insights.css";
export function useInsightIdentity() {
  const s = useSession();
  return `${s.actor.id}:${s.session_id}:${s.actor.revision}:${s.actor.platform_role}`;
}
export function InsightsHeading({
  title,
  description,
  pending,
  refresh,
  children,
}: {
  title: string;
  description?: string;
  pending?: boolean;
  refresh: () => void;
  children?: ReactNode;
}) {
  return (
    <AdminHeading title={title} description={description}>
      {children}
      <IconAction
        label="刷新"
        icon={RefreshCw}
        onClick={refresh}
        disabled={pending}
      />
    </AdminHeading>
  );
}
export function Panel({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="ring-0">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {title}
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {actions ? <CardAction>{actions}</CardAction> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
export function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="insights-metric ring-0">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-1">
        <p className="insights-metric-value">{value}</p>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </CardContent>
    </Card>
  );
}
export function Notice({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Alert>
      <Info />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
export function Loading({
  variant = "dashboard",
}: {
  variant?: "dashboard" | "table";
}) {
  return (
    <div role="status" className="grid min-w-0 gap-4">
      <span className="sr-only">正在读取</span>
      {variant === "table" ? (
        <div aria-hidden="true" className="divide-y rounded-lg border">
          <Skeleton className="h-8 rounded-b-none" />
          {Array.from({ length: 5 }, (_, n) => (
            <div
              key={n}
              className="grid grid-cols-[1fr_2fr_1fr] items-center gap-4 px-3 py-3"
            >
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="ml-auto h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[0, 1, 2, 3].map((n) => (
              <Card key={n} size="sm" className="ring-0">
                <CardHeader>
                  <Skeleton className="h-3 w-20 max-w-full" />
                </CardHeader>
                <CardContent>
                  <Skeleton className="h-7 w-14 max-w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
          <Card className="ring-0">
            <CardHeader>
              <Skeleton className="h-4 w-28" />
            </CardHeader>
            <CardContent>
              <Skeleton className="h-52" />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
export function ReadState({
  error,
  retry,
}: {
  error: string;
  retry: () => void;
}) {
  return (
    <ContentState
      state="error"
      title={error === "forbidden" ? "无权读取此范围" : "暂时无法读取"}
      description={
        error === "forbidden"
          ? "权限已变化，请重新确认当前账号。"
          : "请稍后重试。"
      }
      actions={
        <Button variant="secondary" onClick={retry}>
          重试
        </Button>
      }
    />
  );
}
export function CopyValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="insights-definition">
      <div className="min-w-0">
        <dt>{label}</dt>
        <dd className="insights-code">{value || "—"}</dd>
      </div>
      {value ? (
        <Button
          size="icon"
          variant="ghost"
          aria-label={`复制${label}`}
          onClick={() =>
            navigator.clipboard
              .writeText(value)
              .then(() => toast.success("已复制"))
              .catch(() => toast.error("复制失败，请手动选择文本"))
          }
        >
          <Copy />
        </Button>
      ) : null}
    </div>
  );
}
