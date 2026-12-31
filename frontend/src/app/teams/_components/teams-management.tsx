"use client";

import { Typeset } from "@/components/ui/typeset";
import { Users } from "lucide-react";
import { ContentState } from "@/components/layout/content-state";
import { useSpace } from "@/components/spaces/space-context";
import { TeamDetails } from "@/components/teams/team-details";
import { Button } from "@/components/ui/button";

export function TeamsManagement({ teamID }: { teamID?: string }) {
  const { spaces, selected, pending, error, refresh } = useSpace();
  const teams = spaces.filter((space) => space.kind === "team");
  const active =
    teamID ||
    selected?.team_id ||
    (teams.length === 1 ? teams[0].team_id : undefined);

  return (
    <>
      <Typeset as="h1" className="sr-only">
        我的团队
      </Typeset>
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
