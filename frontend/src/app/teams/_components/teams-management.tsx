"use client";

import { Mail, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { CreateTeamAction } from "@/components/teams/create-team-action";
import { ContentState } from "@/components/layout/content-state";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { useSpace } from "@/components/spaces/space-context";
import { TeamDetails } from "@/components/teams/team-details";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { ToolbarGroup } from "@/components/ui/toolbar";

export function TeamsManagement({ teamID }: { teamID?: string }) {
  const { spaces, selected, pending, error, refresh } = useSpace();
  const router = useRouter();
  const teams = spaces.filter((space) => space.kind === "team");
  const active =
    teamID ||
    selected?.team_id ||
    (teams.length === 1 ? teams[0].team_id : undefined);

  return (
    <>
      <h1 className="sr-only">我的团队</h1>
      <PageActionToolbar label="团队入口">
        <ToolbarGroup appearance="plain" separated>
          <IconAction icon={Mail} label="邀请与授权" href="/invitations" />
          <CreateTeamAction
            onCreated={(id) =>
              router.replace(`/teams/${encodeURIComponent(id)}`)
            }
          />
        </ToolbarGroup>
      </PageActionToolbar>
      {active ? (
        <TeamDetails key={active} id={active} />
      ) : error ? (
        <ContentState
          state="error"
          title="团队暂时无法读取"
          description={error}
          actions={<Button onClick={() => void refresh()}>重试</Button>}
        />
      ) : pending ? (
        <ContentState
          state="loading"
          loadingLayout="table"
          title="正在读取团队"
        />
      ) : teams.length ? (
        <ContentState title="请从侧栏切换到团队空间" icon={Users} />
      ) : (
        <ContentState title="尚未加入团队" icon={Users} />
      )}
    </>
  );
}
