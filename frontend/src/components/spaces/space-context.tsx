"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { PageLoading } from "@/components/layout/loading-state";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { listMySpaces } from "@/api/identity";
import { spacePreference } from "./space-preference";
import {
  useOptionalSession,
  clearPrivateResources,
} from "@/components/auth/session";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  getCreationScope,
  setCreationScope,
  setScopeSwitching,
  subscribeScopeDenied,
} from "@/lib/request";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import { SpaceSwitchGuards, type SpaceSwitchCheck } from "./space-switch-guard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const SpaceContext = createContext<{
  spaces: API.SpaceView[];
  teamCreationEnabled?: boolean;
  selected: API.SpaceView | null;
  pending: boolean;
  error: string;
  refresh: () => Promise<void>;
  select: (id: string, kind?: "scope" | "team") => Promise<void>;
}>({
  spaces: [],
  selected: null,
  pending: false,
  error: "",
  refresh: async () => {},
  select: async () => {},
});
export const useSpace = () => useContext(SpaceContext);
const permissionListeners = new Set<() => Promise<void>>();
export function refreshSpacePermissions() {
  return Promise.allSettled(
    Array.from(permissionListeners, (refresh) => refresh()),
  );
}

export function SpaceProvider({
  children,
  blockUntilReady = true,
}: {
  children: ReactNode;
  blockUntilReady?: boolean;
}) {
  const session = useOptionalSession();
  // A renewed session keeps its selection. A new login starts in personal
  // space even if the same account signs back in without reloading the app.
  const login = session ? `${session.actor.id}:${session.session_id}` : "";
  const [spaces, setSpaces] = useState<API.SpaceView[]>([]);
  const [teamCreationEnabled, setTeamCreationEnabled] = useState<boolean>();
  const [selected, setSelected] = useState<API.SpaceView | null>(null);
  const [selectedLogin, setSelectedLogin] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const [guards] = useState(() => new Set<SpaceSwitchCheck>());
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const confirmResult = useRef<((confirmed: boolean) => void) | null>(null);
  const checking = useRef(false);
  const actorGeneration = useRef(0);

  function settleSwitch(confirmed: boolean) {
    confirmResult.current?.(confirmed);
    confirmResult.current = null;
    setConfirmSwitch(false);
  }

  async function select(id: string, kind: "scope" | "team" = "scope") {
    const current = kind === "team" ? selected?.team_id : selected?.id;
    if (id === current || locked.current || checking.current) return;
    checking.current = true;
    const source = getCreationScope();
    const actorAtStart = actorGeneration.current;
    const stillCurrent = () =>
      actorAtStart === actorGeneration.current && source === getCreationScope();
    try {
      let unsent = false;
      for (const check of Array.from(guards)) {
        const result = await check();
        if (!stillCurrent()) return;
        if (result === false) {
          setNotice("请先确认当前编辑或生成状态，再切换空间。");
          return;
        }
        if (result === "unsent") unsent = true;
      }
      if (!stillCurrent()) return;
      if (
        unsent &&
        !(await new Promise<boolean>((resolve) => {
          confirmResult.current = resolve;
          setConfirmSwitch(true);
        }))
      )
        return;
      if (stillCurrent()) await load({ id, kind });
    } catch (cause) {
      setNotice(authErrorMessage(cause));
    } finally {
      checking.current = false;
    }
  }
  async function load(
    selection?: { id: string; kind: "scope" | "team" },
    background = false,
  ) {
    if (!session || locked.current) return;
    if (
      background &&
      (flight.current || checking.current || selected?.kind !== "team")
    )
      return;
    // A foreground selection always wins over a late permission refresh.
    flight.current?.abort();
    function beginSwitch() {
      locked.current = true;
      setPending(true);
      setError("");
      setScopeSwitching(true);
    }
    if (!background) beginSwitch();
    const controller = new AbortController();
    flight.current = controller;
    try {
      const [result, preference] = await Promise.all([
        listMySpaces({ signal: controller.signal }),
        spacePreference(login),
      ]);
      if (controller.signal.aborted) return;
      if (!Array.isArray(result.items))
        throw new Error("空间信息不完整，请刷新重试。");
      if (
        background &&
        result.team_creation_enabled === teamCreationEnabled &&
        result.items.length === spaces.length &&
        result.items.every((item, i) => {
          const current = spaces[i];
          return (
            current?.id === item.id &&
            current.team_id === item.team_id &&
            current.kind === item.kind &&
            current.name === item.name &&
            current.role === item.role &&
            current.writable === item.writable &&
            current.read_only_reason === item.read_only_reason
          );
        })
      )
        return;
      const requestedID =
        selection?.kind === "team"
          ? result.items.find((item) => item.team_id === selection.id)?.id
          : selection?.id;
      const desired = requestedID ?? preference.id;
      const next =
        result.items.find((s) => s.id === desired) ??
        result.items.find((s) => s.kind === "personal");
      if (!next) throw new Error("暂时无法读取个人空间。");
      if (selection?.kind === "team" && !requestedID)
        setNotice("请从侧栏选择新团队。");
      else if (desired && next.id !== desired)
        setNotice("您已无法访问原空间，已返回个人空间。未重新提交任何创作。");
      if (
        (getCreationScope() !== null && next.id !== getCreationScope()) ||
        (selected &&
          (selected.role !== next.role || selected.writable !== next.writable))
      ) {
        if (background) beginSwitch();
        if (confirmResult.current) settleSwitch(false);
        setCreationScope(null);
        await clearPrivateResources();
        if (controller.signal.aborted) return;
        setGeneration((n) => n + 1);
      }
      setCreationScope(next.id);
      preference.remember(next);
      setSpaces(result.items);
      setTeamCreationEnabled(result.team_creation_enabled);
      setSelected(next);
      setSelectedLogin(login);
    } catch (e) {
      if (!controller.signal.aborted && (!background || locked.current))
        setError(authErrorMessage(e));
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        const switching = locked.current;
        locked.current = false;
        if (switching && !controller.signal.aborted) {
          setScopeSwitching(false);
          setPending(false);
        }
      }
    }
  }
  const loadEvent = useEffectEvent(() => load());
  const recheckTeam = useEffectEvent(() => {
    if (!document.hidden) void load(undefined, true);
  });
  const activeTeam =
    selectedLogin === login && selected?.kind === "team" ? selected.id : null;
  useEffect(() => {
    if (!activeTeam) return;
    // Another administrator can change access while this tab stays focused.
    const check = () => recheckTeam();
    const timer = window.setInterval(check, 30_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [activeTeam]);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadEvent();
    });
    return () => {
      active = false;
      actorGeneration.current += 1;
      if (confirmResult.current) settleSwitch(false);
      flight.current?.abort();
      locked.current = false;
      setScopeSwitching(false);
    };
  }, [login]);
  useEffect(
    () =>
      subscribeScopeDenied(() => {
        if (!locked.current) void loadEvent();
      }),
    [],
  );
  useEffect(() => {
    const refresh = () => loadEvent();
    permissionListeners.add(refresh);
    return () => {
      permissionListeners.delete(refresh);
    };
  }, []);
  return (
    <SpaceContext.Provider
      value={{
        teamCreationEnabled:
          selectedLogin === login ? teamCreationEnabled : undefined,
        spaces: selectedLogin === login ? spaces : [],
        selected: selectedLogin === login ? selected : null,
        pending,
        error,
        refresh: () => load(),
        select,
      }}
    >
      <AlertDialog
        open={confirmSwitch}
        onOpenChange={(open) => {
          if (!open) settleSwitch(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>切换空间？</AlertDialogTitle>
            <AlertDialogDescription>
              切换后，当前空间尚未发送的输入会被清除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续编辑</AlertDialogCancel>
            <AlertDialogAction onClick={() => settleSwitch(true)}>
              切换空间
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {notice ? (
        <FeedbackToast
          message={notice}
          tone="info"
          onDismiss={() => setNotice("")}
        />
      ) : null}
      {error ? (
        <FeedbackToast
          message={error}
          action={{
            label: "重新读取空间",
            onClick: () => {
              setError("");
              void load();
            },
          }}
        />
      ) : null}
      <SpaceSwitchGuards.Provider value={guards}>
        <div key={`${login}:${generation}`} className="contents">
          {blockUntilReady &&
          session &&
          (!selected || selectedLogin !== login) ? (
            error && !pending ? (
              <ContentState
                state="error"
                title="暂时无法打开空间"
                description={error}
                actions={<Button onClick={() => void load()}>重试</Button>}
              />
            ) : (
              <PageLoading message="正在加载…" />
            )
          ) : (
            children
          )}
        </div>
      </SpaceSwitchGuards.Provider>
    </SpaceContext.Provider>
  );
}

export function SpaceGate({
  children,
  loading,
}: {
  children: ReactNode;
  loading?: ReactNode;
}) {
  const session = useOptionalSession(),
    space = useSpace();
  if (!session || space.selected) return children;
  if (space.error && !space.pending)
    return (
      <ContentState
        state="error"
        title="暂时无法打开空间"
        description={space.error}
        actions={<Button onClick={() => void space.refresh()}>重试</Button>}
      />
    );
  return loading ?? <PageLoading message="正在确认创作归属…" />;
}
export function SpaceSwitcher({ compact = false }: { compact?: boolean }) {
  const { spaces, selected, pending, select } = useSpace();
  const session = useOptionalSession();
  if (!session) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        disabled={pending || !selected}
        value={selected?.id ?? ""}
        onValueChange={(selectedValue) => void select(selectedValue)}
      >
        <SelectTrigger className="max-w-48 truncate" aria-label="当前创作空间">
          <SelectValue placeholder="正在读取空间" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {spaces.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.name}
                {!s.writable ? "（只读）" : ""}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {!compact && (
        <>
          <Link href="/teams" className="text-sm underline">
            团队
          </Link>
        </>
      )}
    </div>
  );
}
