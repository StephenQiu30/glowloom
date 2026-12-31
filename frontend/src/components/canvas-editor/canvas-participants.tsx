"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  usePresence,
  type CanvasActivity,
  activityPriority,
  presenceColors,
} from "@glowloom/canvas";
import { useId, useState } from "react";
import { cn } from "cn";
import useSWR from "swr";
import { getScopeGeneration, getSessionGeneration } from "@/lib/request";
import { LocateFixed } from "lucide-react";
import { listTeamMembers, teamMemberAvatar } from "@/api/identity";
import { getMyAvatar } from "@/api/media";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import {
  Avatar,
  AvatarImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
} from "@/components/ui/avatar";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
} from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type {
  CanvasEditorCapacity,
  YjsPeer,
} from "@/components/canvas/canvas-live-packet";

import {
  activityTargets,
  activityTargetName,
  canvasActivityLabels,
  type ActivityNodes,
  type CanvasActivityControls,
} from "./lib/canvas-activities";

type Navigation = {
  nodes?: ActivityNodes;
  onLocate?: CanvasActivityControls["locate"];
};

/** Presence is a list of connections; the toolbar represents people. */
export function participantUserIDs(
  actorID: string,
  peers: readonly Pick<YjsPeer, "actorId">[],
) {
  return [
    actorID,
    ...Array.from(
      new Set(
        peers.map((peer) => peer.actorId).filter((id) => id && id !== actorID),
      ),
    ).sort(),
  ];
}

type DirectoryContext = {
  actor: API.MeView;
  scopeID: string;
  sessionID: string;
  requestGeneration: string;
  teamID?: string;
  userIDs: string[];
};
type Context = DirectoryContext &
  Navigation & {
    color: (id: string) => string;
    profile: ReturnType<typeof useParticipantDirectory>;
    activityByUser: ReadonlyMap<string, YjsPeer>;
    editorCapacity?: CanvasEditorCapacity;
    writable?: boolean;
    localActivity?: CanvasActivity | null;
  };
type Person = {
  id: string;
  name: string;
  assetID: string;
  avatarURL?: string;
};

// Cursor labels and gesture badges mount and unmount throughout a drag.
// Keep directory revalidation with the roster, keyed by membership and scope.
function useParticipantDirectory(context: DirectoryContext | null) {
  return useSWR(
    context?.teamID && context.userIDs.length > 1
      ? [
          "canvas-participants",
          context.actor.id,
          context.sessionID,
          context.requestGeneration,
          context.scopeID,
          context.teamID,
          context.userIDs.join(","),
        ]
      : null,
    async () => {
      const people: Record<string, Person> = {};
      if (!context?.teamID) return people;
      const wanted = new Set(context.userIDs.slice(1));
      let cursor: string | undefined;
      const visited = new Set<string>();
      do {
        const page = await listTeamMembers({
          id: context.teamID,
          limit: 100,
          status: "active",
          cursor,
        });
        for (const member of page.items ?? []) {
          if (wanted.delete(member.user_id))
            people[member.user_id] = {
              id: member.user_id,
              name: member.display_name,
              assetID: member.avatar_asset_id,
              avatarURL: member.avatar_url,
            };
        }
        cursor = page.next_cursor || undefined;
        if (cursor && visited.has(cursor))
          throw new Error("参与者列表暂时不可用");
        if (cursor) visited.add(cursor);
      } while (cursor && wanted.size);
      return people;
    },
    {
      refreshInterval: 60_000,
      shouldRetryOnError: false,
      keepPreviousData: false,
    },
  );
}

export function useCanvasParticipant(
  id: string,
  context: Context,
  loadAvatar = true,
) {
  const self = id === context.actor.id;
  const { profile } = context;
  const person: Person = self
    ? {
        id,
        name: context.actor.display_name,
        assetID: context.actor.avatar_asset_id,
      }
    : (!profile.error && profile.data?.[id]) || { id, name: "", assetID: "" };
  const avatar = useSWR(
    loadAvatar && person.assetID && (self || !person.avatarURL)
      ? [
          "canvas-participant-avatar",
          context.actor.id,
          context.sessionID,
          context.requestGeneration,
          context.scopeID,
          context.teamID,
          id,
          person.assetID,
        ]
      : null,
    () =>
      self ? getMyAvatar() : teamMemberAvatar({ id: context.teamID!, uid: id }),
    {
      refreshInterval: (data) => {
        const expires = Date.parse(data?.expires_at ?? "");
        return Number.isFinite(expires)
          ? Math.max(5_000, expires - Date.now() - 10_000)
          : 45_000;
      },
      shouldRetryOnError: false,
      keepPreviousData: false,
    },
  );
  const peer = context.activityByUser.get(id);
  const writable = self ? context.writable : peer?.writable;
  const activity = self ? context.localActivity : peer?.activity;
  const active = writable === true && activity && activity.kind !== "select";
  return {
    detail: active
      ? canvasActivityLabels[activity.kind]
      : writable === false
        ? "只读在线"
        : writable === true
          ? "可编辑"
          : "在线",
    name: person.name.trim() || (self ? "我" : "协作者"),
    self,
    url:
      !self && person.avatarURL
        ? person.avatarURL
        : !avatar.error
          ? avatar.data?.url
          : undefined,
    loading: !self && profile.isLoading,
    unavailable:
      !self &&
      (!context.teamID ||
        !!profile.error ||
        (!!profile.data && !profile.data[id])),
    avatarError: !!avatar.error,
    retry: () => {
      void profile.mutate();
      void avatar.mutate();
    },
  };
}
type Profile = ReturnType<typeof useCanvasParticipant>;

function Face({
  profile,
  badge = false,
}: {
  profile: Profile;
  badge?: boolean;
}) {
  return (
    <>
      <AvatarImage src={profile.url} alt="" />
      <AvatarFallback>{Array.from(profile.name)[0]}</AvatarFallback>
      {badge && (
        <AvatarBadge
          className="bg-(--canvas-presence-online)"
          aria-hidden="true"
        />
      )}
    </>
  );
}
function ParticipantAvatar({ id, context }: { id: string; context: Context }) {
  const profile = useCanvasParticipant(id, context);
  return (
    <Avatar title={profile.name}>
      <Face profile={profile} />
    </Avatar>
  );
}

function ParticipantRow({ id, context }: { id: string; context: Context }) {
  const profile = useCanvasParticipant(id, context);
  const peer = context.activityByUser.get(id);
  const target =
    !profile.self && peer && context.nodes && context.onLocate
      ? activityTargetName(activityTargets(peer, context.nodes))
      : "";
  return (
    <Item role="listitem" size="xs" className="min-h-11 flex-nowrap">
      <ItemMedia>
        <Avatar>
          <Face profile={profile} badge />
        </Avatar>
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="max-w-full">
          <Typeset as="span" className="truncate">
            {profile.name}
            {profile.self ? "（你）" : ""}
          </Typeset>
        </ItemTitle>
        {target && (
          <ItemDescription className="truncate" title={target}>
            {target}
          </ItemDescription>
        )}
        {profile.loading && (
          <ItemDescription role="status">正在读取参与者信息…</ItemDescription>
        )}
        {(profile.unavailable || profile.avatarError) && (
          <>
            <ItemDescription role="alert">
              {profile.unavailable
                ? "暂时无法读取参与者信息"
                : "头像暂时无法加载，已显示默认头像"}
            </ItemDescription>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11 self-start"
              onClick={profile.retry}
            >
              重新读取
            </Button>
          </>
        )}
      </ItemContent>
      <ItemActions className="shrink-0">
        <Badge variant="secondary">
          <ParticipantMark color={context.color(id)} />
          {profile.detail}
        </Badge>
        {peer && target && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="max-sm:size-11 [@media(pointer:coarse)]:size-11"
            title="定位到画布"
            aria-label={`定位到${profile.name}的${target}`}
            onClick={() => context.onLocate?.(peer.clientId)}
          >
            <LocateFixed />
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}

export function ParticipantMark({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-1.5 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}

function Roster({ ids, context }: { ids: string[]; context: Context }) {
  return (
    <>
      {context.editorCapacity && (
        <div className="grid gap-1 text-xs text-muted-foreground">
          <Typeset>
            项目编辑席位 {context.editorCapacity.count} /{" "}
            {context.editorCapacity.limit}
          </Typeset>
          {context.editorCapacity.waiting && (
            <Typeset>席位释放后将自动恢复编辑。</Typeset>
          )}
        </div>
      )}
      <ScrollArea className="min-h-0 [&>[data-slot=scroll-area-viewport]]:max-h-[min(18rem,55dvh)]">
        <ItemGroup className="gap-1">
          {ids.map((id) => (
            <ParticipantRow key={id} id={id} context={context} />
          ))}
        </ItemGroup>
      </ScrollArea>
    </>
  );
}

function Participants({
  ids,
  context,
  showSelf,
  compact,
}: {
  ids: string[];
  context: Context;
  showSelf: boolean;
  compact: boolean;
}) {
  // Both queries partition private data by actor, session, scope and generation.
  const titleID = useId();
  const [open, setOpen] = useState(false);
  const roster = (
    <Roster
      ids={ids}
      context={
        context.onLocate
          ? {
              ...context,
              onLocate: (clientID) => {
                context.onLocate?.(clientID);
                setOpen(false);
              },
            }
          : context
      }
    />
  );
  const shown = showSelf ? ids : ids.filter((id) => id !== context.actor.id);
  if (!shown.length) return null;
  const maximum = compact ? 1 : 3;
  const overflow = shown.length - maximum;
  const trigger = (
    <Button
      type="button"
      variant="ghost"
      aria-label={`查看 ${ids.length} 位在线参与者`}
      className={cn(
        "h-auto min-h-9 px-1 py-0.5 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11",
        compact && "min-h-11 min-w-11",
      )}
    >
      <AvatarGroup asChild>
        <span>
          {shown.slice(0, maximum).map((id) => (
            <ParticipantAvatar key={id} id={id} context={context} />
          ))}
          {overflow > 0 && (
            <AvatarGroupCount asChild>
              <span>+{overflow}</span>
            </AvatarGroupCount>
          )}
        </span>
      </AvatarGroup>
    </Button>
  );
  if (compact) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent
          side="bottom"
          aria-label="在线参与者"
          data-canvas-no-zoom
          data-canvas-shortcuts-ignore
          className="max-h-[85dvh] px-4 pb-4 [&>[data-slot=sheet-close]]:min-h-11 [&>[data-slot=sheet-close]]:min-w-11"
        >
          <SheetHeader className="pr-12 pl-0">
            <SheetTitle>在线参与者 · {ids.length} 人</SheetTitle>
            <SheetDescription className="sr-only">
              查看在线协作者和项目编辑席位。
            </SheetDescription>
          </SheetHeader>
          {roster}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-labelledby={titleID}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        className="w-84 max-w-[calc(100dvw-2rem)]"
      >
        <PopoverTitle id={titleID}>在线参与者 · {ids.length} 人</PopoverTitle>
        {roster}
      </PopoverContent>
    </Popover>
  );
}

export function CanvasParticipants({
  client,
  actorID,
  scopeID,
  connected,
  editorCapacity,
  writable,
  nodes,
  onLocate,
  showSelf = true,
  compact = false,
}: Navigation & {
  client: CanvasYjsLiveSession;
  actorID: string;
  scopeID: string;
  connected: boolean;
  editorCapacity?: CanvasEditorCapacity;
  writable?: boolean;
  showSelf?: boolean;
  compact?: boolean;
}) {
  const { peers, localActivity } = usePresence(client);
  const context = useCanvasParticipantContext(
    actorID,
    scopeID,
    connected ? peers : [],
    writable,
  );
  if (!connected)
    return showSelf ? (
      <Typeset
        as="span"
        variant="caption"
        role="status"
        className="sr-only md:not-sr-only"
      >
        协作连接已断开，在线状态未知
      </Typeset>
    ) : null;
  if (!context) return null;
  return (
    <Participants
      key={`${context.sessionID}:${scopeID}`}
      ids={context.userIDs}
      showSelf={showSelf}
      compact={compact}
      context={{ ...context, editorCapacity, localActivity, nodes, onLocate }}
    />
  );
}

export function useCanvasParticipantContext(
  actorID: string,
  scopeID: string,
  peers: readonly YjsPeer[],
  writable?: boolean,
): Context | null {
  const session = useOptionalSession();
  const { spaces } = useSpace();
  const userIDs = participantUserIDs(actorID, peers);
  const directory =
    session?.actor.id === actorID
      ? {
          actor: session.actor,
          sessionID: session.session_id,
          requestGeneration: `${getSessionGeneration()}:${getScopeGeneration()}`,
          scopeID,
          teamID:
            spaces.find((item) => item.id === scopeID)?.team_id || undefined,
          userIDs,
        }
      : null;
  const profile = useParticipantDirectory(directory);
  if (!directory) return null;
  const activityByUser = new Map<string, YjsPeer>();
  for (const peer of peers) {
    const current = activityByUser.get(peer.actorId);
    // Prefer an active gesture over a selection from another tab.
    const priority = activityPriority(peer);
    const currentPriority = current ? activityPriority(current) : -1;
    if (
      priority > currentPriority ||
      (priority === currentPriority &&
        current &&
        peer.updatedAt > current.updatedAt)
    )
      activityByUser.set(peer.actorId, peer);
  }
  const joined = new Map<string, string>();
  for (const peer of peers) {
    const previous = joined.get(peer.actorId);
    if (peer.joinedAt && (!previous || peer.joinedAt < previous))
      joined.set(peer.actorId, peer.joinedAt);
  }
  const others = userIDs
    .slice(1)
    .sort((first, second) =>
      (joined.get(first) ?? "").localeCompare(joined.get(second) ?? ""),
    );
  return {
    ...directory,
    profile,
    userIDs: [actorID, ...others],
    activityByUser,
    writable,
    color: presenceColors(
      userIDs.filter((id) =>
        id === actorID ? writable : activityByUser.get(id)?.writable,
      ),
    ),
  };
}
