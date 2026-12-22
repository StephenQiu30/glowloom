"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { SWRConfig, useSWRConfig } from "swr";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useOptionalSession } from "@/components/auth/session";
import { ContentState } from "@/components/layout/content-state";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageToolbar } from "@/components/layout/page-toolbar";
import { IconAction } from "@/components/ui/icon-action";
import { ToolbarGroup } from "@/components/ui/toolbar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EvalsPanel } from "./_components/evals-panel";
import { HitlPanel } from "./_components/hitl-panel";
import { MemoryPanel, QualityPanel } from "./_components/quality-panel";

const panels = [
  ["quality", "解析质量", QualityPanel],
  ["memory", "记忆与上下文", MemoryPanel],
  ["evals", "动态 Evals", EvalsPanel],
  ["hitl", "HITL 与策略", HitlPanel],
] as const;

export function AgentGovernanceConsole() {
  const session = useOptionalSession();
  if (!session || !isPlatformAdmin(session.actor.platform_role))
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="此页面仅向平台管理员开放。"
      />
    );
  return (
    <SWRConfig
      key={`${session.session_id}/${session.actor.id}/${session.actor.revision}`}
      value={{
        provider: () => new Map(),
        shouldRetryOnError: false,
        keepPreviousData: false,
      }}
    >
      <GovernanceTabs />
    </SWRConfig>
  );
}

function GovernanceTabs() {
  const [tab, setTab] = useState("quality");
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  return (
    <div className="admin-page">
      <h1 className="sr-only">Agent 治理</h1>
      <PageToolbar portal slot="header-actions">
        <ToolbarGroup>
          <IconAction
            label="刷新数据"
            icon={RefreshCw}
            variant="ghost"
            data-size="toolbar-icon"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void mutate(() => true).finally(() => setBusy(false));
            }}
          />
        </ToolbarGroup>
      </PageToolbar>
      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <HeaderNavigation label="Agent 治理视图" active={tab}>
          <TabsList variant="line" aria-label="Agent 治理视图">
            {panels.map(([id, label]) => (
              <TabsTrigger key={id} value={id}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </HeaderNavigation>
        {panels.map(([id, , Content]) => (
          <TabsContent key={id} value={id} className="mt-0 space-y-5">
            <Content />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
