"use client";

import { Typeset } from "@/components/ui/typeset";
import { isTeamManager } from "@/components/teams/team-labels";
import { useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { ArrowRightLeft, Sparkle } from "lucide-react";
import { useOptionalSession } from "@/components/auth/session";
import { teamRoleLabel } from "@/components/teams/team-labels";
import {
  TeamWorkspaceDialog,
  type TeamDialogView,
} from "@/components/teams/team-workspace-dialog";
import { SpaceAvatar } from "./space-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { useSpace } from "./space-context";
import { getCreationScope } from "@/lib/request";
import styles from "./sidebar-space-menu.module.css";

function SpaceOption({
  space,
  name,
  detail,
}: {
  space: API.SpaceView;
  name: string;
  detail: string;
}) {
  return (
    <DropdownMenuRadioItem
      value={space.id}
      aria-label={`${name}，${detail}`}
      textValue={name}
      className={styles.option}
    >
      <SpaceAvatar name={name} avatarUrl={space.avatar_url} />
      <span className="flex min-w-0 flex-col">
        <Typeset as="span" className="truncate">
          {name}
        </Typeset>
        <Typeset as="span" className={styles.caption}>
          {detail}
        </Typeset>
      </span>
    </DropdownMenuRadioItem>
  );
}

export function SidebarSpaceMenu({
  allowTeamDialog = false,
}: {
  allowTeamDialog?: boolean;
}) {
  const session = useOptionalSession();
  const { spaces, selected, pending, select, teamCreationEnabled } = useSpace();
  const pathname = usePathname();
  const router = useRouter();
  const { open, isMobile, setOpenMobile } = useSidebar();
  const [view, setView] = useState<TeamDialogView | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  if (!session) return null;

  const personal = spaces.find((space) => space.kind === "personal");
  const teams = spaces.filter((space) => space.kind === "team");
  const compact = !isMobile && !open;
  const account = session.actor.display_name?.trim() || "创作者";
  const label = selected?.name || "个人空间";
  const currentTeamID = selected?.team_id;
  const teamLabel =
    selected?.kind === "team" &&
    isTeamManager(selected.role) &&
    selected.writable
      ? "管理团队"
      : "查看团队";
  const manageHref = currentTeamID
    ? `/teams/${encodeURIComponent(currentTeamID)}`
    : "/teams";
  const closeMobile = () => setOpenMobile(false);
  function openTeamDialog(next: TeamDialogView) {
    openingDialog.current = true;
    setView(next);
  }
  async function selectSpace(id: string) {
    if (id === selected?.id) return;
    await select(id);
    if (
      pathname?.startsWith("/teams/") &&
      window.location.pathname === pathname &&
      getCreationScope() === id
    ) {
      router.replace("/teams");
    }
  }
  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            className={styles.trigger}
            data-compact={compact}
            aria-label={`切换空间，当前${label}`}
            title={compact ? label : undefined}
            disabled={pending || !selected}
          >
            <SpaceAvatar
              name={selected?.kind === "team" ? label : account}
              avatarUrl={selected?.avatar_url}
              small
            />
            {!compact && (
              <>
                <Typeset
                  as="span"
                  className="min-w-0 flex-1 truncate text-left"
                >
                  {label}
                </Typeset>
                <ArrowRightLeft aria-hidden="true" className="size-3.5" />
              </>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label="当前空间"
          className={styles.menu}
          align="start"
          side={isMobile ? "bottom" : "right"}
          sideOffset={isMobile ? 4 : 12}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (openingDialog.current) {
              event.preventDefault();
              openingDialog.current = false;
            }
          }}
        >
          <DropdownMenuRadioGroup
            value={selected?.id}
            onValueChange={(id) => void selectSpace(id)}
          >
            {personal && (
              <DropdownMenuGroup aria-label="个人空间">
                <DropdownMenuLabel className={styles.heading}>
                  个人空间
                </DropdownMenuLabel>
                <SpaceOption
                  space={personal}
                  name={account}
                  detail="仅自己可见"
                />
              </DropdownMenuGroup>
            )}
            <DropdownMenuGroup aria-label="团队空间" className={styles.teams}>
              <DropdownMenuLabel className={styles.heading}>
                团队空间
              </DropdownMenuLabel>
              {teams.map((team) => (
                <SpaceOption
                  key={team.id}
                  space={team}
                  name={team.name}
                  detail={
                    team.read_only_reason === "archived"
                      ? "已归档"
                      : team.read_only_reason === "governance_blocked"
                        ? "待接管"
                        : team.writable || team.role === "viewer"
                          ? teamRoleLabel(team.role)
                          : "只读"
                  }
                />
              ))}
            </DropdownMenuGroup>
          </DropdownMenuRadioGroup>
          <DropdownMenuGroup>
            {teams.length > 0 &&
              (allowTeamDialog ? (
                <DropdownMenuItem
                  onSelect={() =>
                    openTeamDialog(
                      currentTeamID ? { teamID: currentTeamID } : "list",
                    )
                  }
                >
                  {teamLabel}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem asChild>
                  <Link href={manageHref} onNavigate={closeMobile}>
                    {teamLabel}
                  </Link>
                </DropdownMenuItem>
              ))}
            {selected?.kind === "personal" && teamCreationEnabled !== false && (
              <DropdownMenuItem
                className={styles.create}
                onSelect={() => openTeamDialog("create")}
              >
                创建团队{" "}
                <Sparkle aria-hidden="true" className={styles.sparkle} />
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {view && (
        <TeamWorkspaceDialog
          view={view}
          onViewChange={setView}
          onClose={() => setView(null)}
          returnFocusRef={trigger}
        />
      )}
    </SidebarMenuItem>
  );
}
