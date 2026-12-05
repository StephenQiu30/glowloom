"use client";

import type { RefObject } from "react";
import Link from "next/link";
import { ChevronRight, Mail, Plus, Users } from "lucide-react";
import { cn } from "cn";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ContentState } from "@/components/layout/content-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { useSpace } from "@/components/spaces/space-context";

import { teamRoleLabel } from "@/components/teams/team-labels";
import { SpaceAvatar } from "@/components/spaces/space-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToolbarGroup } from "@/components/ui/toolbar";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";

export function TeamDirectory({
  createTrigger,
  onNavigateAway,
  onCreate,
  onSelect,
}: {
  createTrigger?: RefObject<HTMLButtonElement | null>;
  onNavigateAway?: () => void;
  onCreate?: () => void;
  onSelect?: (id: string) => void;
}) {
  const { spaces, selected, pending, error, refresh } = useSpace();
  const teams = spaces.filter((space) => space.kind === "team");
  const inDialog = Boolean(onCreate);
  const toolbarAction = "h-(--toolbar-control-size)";
  const actions = (
    <>
      <Button
        asChild
        variant="ghost"
        size={inDialog ? "sm" : "default"}
        className={cn(!inDialog && toolbarAction)}
      >
        <Link href="/invitations" onNavigate={onNavigateAway}>
          <Mail data-icon="inline-start" />
          邀请与授权
        </Link>
      </Button>
      {onCreate ? (
        <Button ref={createTrigger} onClick={onCreate} size="sm">
          <Plus data-icon="inline-start" />
          创建团队
        </Button>
      ) : (
        <Button asChild className={toolbarAction}>
          <Link href="/teams/new">
            <Plus data-icon="inline-start" />
            创建团队
          </Link>
        </Button>
      )}
    </>
  );

  return (
    <div className="grid w-full max-w-5xl min-w-0 gap-(--layout-gap)">
      {onCreate ? (
        <>
          <DialogHeader className="pr-10">
            <DialogTitle tabIndex={-1}>我的团队</DialogTitle>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </>
      ) : (
        <>
          <PageHeader title="我的团队" />
          <PageActionToolbar label="团队操作">
            <ToolbarGroup appearance="plain" separated>
              {actions}
            </ToolbarGroup>
          </PageActionToolbar>
        </>
      )}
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
        <ItemGroup
          aria-label="已加入的团队"
          className={cn(
            !inDialog &&
              "grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-(--layout-gap)",
          )}
        >
          {teams.map((team) => (
            <div key={team.id} role="listitem" className="min-w-0">
              <Item
                asChild
                variant="muted"
                size="sm"
                className="h-full flex-nowrap"
              >
                <Link
                  href={`/teams/${encodeURIComponent(team.team_id)}`}
                  onNavigate={
                    onSelect
                      ? (event) => {
                          event.preventDefault();
                          onSelect(team.team_id);
                        }
                      : undefined
                  }
                >
                  <SpaceAvatar name={team.name} />
                  <ItemContent className="min-w-0">
                    <ItemTitle className="max-w-full">
                      <span className="truncate">{team.name}</span>
                    </ItemTitle>
                    <ItemDescription>
                      {teamRoleLabel(team.role)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="shrink-0">
                    {!inDialog && selected?.id === team.id && (
                      <Badge variant="secondary">当前空间</Badge>
                    )}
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
    </div>
  );
}
