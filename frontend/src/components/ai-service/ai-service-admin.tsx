"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useOptionalSession } from "@/components/auth/session";
import { ContentState } from "@/components/layout/content-state";
import { HeaderLinks } from "@/components/layout/header-navigation";
import { CreditManagement } from "./credit-management";
import { UnifiedGatewayConsole } from "./unified-gateway-console";

type Entry = "models" | "providers" | "suppliers" | "requests" | "billing";

const serviceLinks = [
  ["providers", "/admin/providers", "供应商"],
  ["models", "/admin/models", "模型与路由"],
  ["requests", "/admin/models/requests", "请求记录"],
] as const;

export function AiServiceAdmin({
  entry = "models",
}: {
  entry?: Entry;
  entityID?: string;
  initialProvider?: string;
  channelView?: string;
}) {
  const session = useOptionalSession();
  if (!session || !isPlatformAdmin(session.actor.platform_role)) {
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="此页面仅向平台管理员开放。"
      />
    );
  }
  if (entry === "billing") {
    return (
      <CreditManagement key={session.session_id} actorID={session.actor.id} />
    );
  }
  return (
    <>
      <HeaderLinks
        label="AI 网关"
        active={entry === "suppliers" ? "providers" : entry}
        links={serviceLinks.map(([id, href, label]) => ({
          id,
          href,
          label,
        }))}
      />
      <UnifiedGatewayConsole
        key={`${session.actor.id}:${entry}`}
        actorID={session.actor.id}
        entry={entry}
      />
    </>
  );
}
