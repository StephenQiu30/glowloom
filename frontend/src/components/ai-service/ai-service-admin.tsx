"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useOptionalSession } from "@/components/auth/session";
import { ContentState } from "@/components/layout/content-state";
import { HeaderLinks } from "@/components/layout/header-navigation";
import { CreditManagement } from "./credit-management";
import { GatewayWorkspace } from "./gateway/workspace";
import {
  gatewayLinks,
  type GatewaySearch,
  type GatewayView,
} from "./gateway/navigation";
type Entry = GatewayView | "suppliers" | "providers" | "billing";

export function AiServiceAdmin({
  entry = "models",
  query,
}: {
  entry?: Entry;
  query?: GatewaySearch;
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
  const view =
    entry === "suppliers" || entry === "providers" ? "channels" : entry;
  return (
    <>
      <HeaderLinks
        className="max-md:gap-0 max-md:[&>a]:px-1.5"
        label="AI 网关"
        active={view}
        links={gatewayLinks}
      />
      <GatewayWorkspace
        key={session.session_id + ":" + view}
        actorID={session.actor.id}
        view={view}
        query={query ?? { filters: {}, ignored: false }}
      />
    </>
  );
}
