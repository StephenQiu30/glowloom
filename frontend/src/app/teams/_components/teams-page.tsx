"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronRight, Mail, Plus, Users } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { ContentState } from "@/components/layout/content-state";
import { useSpace } from "@/components/spaces/space-context";
import { CreateTeamDialog } from "@/components/teams/create-team-dialog";
import { teamRoleLabel } from "@/components/teams/team-labels";
import { SpaceAvatar } from "@/components/spaces/space-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";

export function TeamsPage() {
  const { spaces, selected, pending, error, refresh } = useSpace();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const teams = spaces.filter((space) => space.kind === "team");

  useEffect(() => {
    // The platform team directory links directly to this creation flow.
    function openFromAnchor() {
      if (window.location.hash === "#team-create") setOpen(true);
    }
    openFromAnchor();
    window.addEventListener("hashchange", openFromAnchor);
    return () => window.removeEventListener("hashchange", openFromAnchor);
  }, []);
  return (
    <div className="grid w-full max-w-5xl min-w-0 gap-(--layout-gap)">
      <PageHeader title="我的团队">
        <Button asChild variant="ghost" size="sm">
          <Link href="/invitations">
            <Mail data-icon="inline-start" />
            邀请与授权
          </Link>
        </Button>
        <Button
          id="team-create"
          ref={trigger}
          onClick={() => setOpen(true)}
          size="sm"
        >
          <Plus data-icon="inline-start" />
          创建团队
        </Button>
      </PageHeader>
      {error ? (
        <ContentState
          state="error"
          title="团队暂时无法读取"
          description={error}
          actions={<Button onClick={() => void refresh()}>重试</Button>}
        />
      ) : pending && !selected ? (
        <ContentState state="loading" title="正在读取团队" />
      ) : teams.length ? (
        <ItemGroup aria-label="已加入的团队">
          {teams.map((team) => (
            <div key={team.id} role="listitem">
              <Item asChild variant="muted" size="sm" className="flex-nowrap">
                <Link href={`/teams/${encodeURIComponent(team.team_id)}`}>
                  <SpaceAvatar name={team.name} />
                  <ItemContent className="min-w-0">
                    <ItemTitle className="max-w-full">
                      <span className="truncate">{team.name}</span>
                    </ItemTitle>
                    <ItemDescription>
                      {teamRoleLabel(team.role)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {!team.writable && <Badge variant="secondary">只读</Badge>}
                    <ChevronRight aria-hidden size={16} />
                  </ItemActions>
                </Link>
              </Item>
            </div>
          ))}
        </ItemGroup>
      ) : (
        <ContentState title="尚未加入团队" icon={Users} />
      )}
      <CreateTeamDialog
        open={open}
        returnFocusRef={trigger}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next && window.location.hash === "#team-create") {
            window.history.replaceState(
              window.history.state,
              "",
              window.location.pathname + window.location.search,
            );
          }
        }}
      />
    </div>
  );
}
