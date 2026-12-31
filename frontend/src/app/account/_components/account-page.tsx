"use client";
import { Typeset } from "@/components/ui/typeset";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldDescription,
} from "@/components/ui/field";
import { useEffect, useRef, useState, useId } from "react";
import Link from "next/link";
import { useSpace } from "@/components/spaces/space-context";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { ArrowLeft, ChevronRight, Check, MoreHorizontal } from "lucide-react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { ProfileShare } from "./profile-share";
import { SettingsSkeleton } from "./settings-skeleton";
import { DialogTitle } from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { useAccountPreferences } from "@/components/account/account-preferences";
import { BoundAvatar } from "@/components/account/avatar-editor";
import { useAvatarStoreApi } from "@/components/account/avatar-store";
import { ProfileAvatarPicker, type AvatarDraft } from "./profile-avatar-picker";
import { getMyAvatar, uploadMyAvatar } from "@/api/media";
import { PageLayout } from "@/components/layout/page-layout";
import {
  useSession,
  useSessionUpdate,
  revokeSession,
  clearPrivateSession,
} from "@/components/auth/session";
import { authErrorMessage, requireAccepted } from "@/components/auth/contracts";
import { PasswordChange } from "./password-change";
import {
  getMe,
  updateMe,
  getMySessions,
  deleteSession,
  revokeOtherSessions,
  getMySecurityEvents,
  previewAccountDeletion,
  reauthenticate,
  startAccountDeletion,
  confirmAccountDeletion,
} from "@/api/identity";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";

function DeletionDuties({
  duties,
  onClose,
}: {
  duties: string[];
  onClose: () => void;
}) {
  const { spaces } = useSpace();
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <Typeset>注销前，请先完成职责交接。</Typeset>
        <ul className="grid gap-1">
          {duties.map((duty) => {
            const [role, teamID] = duty.split(":");
            if (
              role === "platform_admin" ||
              role === "last_platform_administrator"
            )
              return <li key={duty}>请先指定另一位可用的平台管理员。</li>;
            const team =
              teamID &&
              spaces.find((s) => s.kind === "team" && s.team_id === teamID);
            return (
              <li key={duty}>
                {team && (
                  <Link
                    className="underline underline-offset-4"
                    href={"/teams/" + encodeURIComponent(teamID)}
                    onClick={onClose}
                  >
                    {team.name}
                  </Link>
                )}
                {team && " · "}
                {role === "team_owner"
                  ? "请先转让团队所有权。"
                  : "请联系平台管理员确认团队负责人。"}
              </li>
            );
          })}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function Settings({
  embedded = false,
  inline = false,
  initialView = "home",
  onClose = () => {},
}: {
  embedded?: boolean;
  inline?: boolean;
  initialView?: string;
  onClose?: () => void;
}) {
  const formFieldId = useId();

  const session = useSession();
  const updateSession = useSessionUpdate();
  const avatarStore = useAvatarStoreApi();
  const router = useRouter();
  const { setTheme } = useTheme();
  const [tab, setTab] = useState(initialView);
  const {
    query: {
      data: preferences,
      error: preferenceError,
      isLoading: loadingPreferences,
      mutate: refreshPreferences,
    },
    save: patchPreferences,
  } = useAccountPreferences(session.actor.id);
  const background = preferences?.canvas_background ?? "dots";
  const theme = preferences?.theme ?? "dark";
  const [profile, setProfile] = useState<API.MeView | null>(null);
  const [avatarDraft, setAvatarDraft] = useState<AvatarDraft>(null);
  const [bio, setBio] = useState("");
  const [name, setName] = useState("");
  const [suffixDraft, setSuffixDraft] = useState<string>();
  const suffix = suffixDraft ?? preferences?.prompt_suffix ?? "";
  const [sessions, setSessions] = useState<API.SessionItemView[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState({
    profile: true,
    sessions: true,
    events: true,
  });
  const [blockErrors, setBlockErrors] = useState<
    Partial<Record<"profile" | "sessions" | "events", string>>
  >({});
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [events, setEvents] = useState<API.SecurityEventPageView | null>(null);
  const [impact, setImpact] = useState<API.DeletionImpactView | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [operation, setOperation] = useState("");
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const flight = useRef<AbortController | null>(null);
  const locked = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    flight.current = controller;
    function load<T>(
      block: keyof typeof loadingBlocks,
      result: Promise<T>,
      apply: (value: T) => void,
    ) {
      result
        .then((value) => {
          if (!controller.signal.aborted) apply(value);
        })
        .catch((reason) => {
          if (!controller.signal.aborted)
            setBlockErrors((current) => ({
              ...current,
              [block]: readErrorMessage(reason),
            }));
        })
        .finally(() => {
          if (!controller.signal.aborted)
            setLoadingBlocks((current) => ({ ...current, [block]: false }));
        });
    }
    load("profile", getMe({ signal: controller.signal }), (p) => {
      setProfile(p);
      setImpact(null);
      setOperation("");
      setName(p.display_name);
      setBio(p.bio ?? "");
    });
    load("sessions", getMySessions({ signal: controller.signal }), (devices) =>
      setSessions(devices.items),
    );
    return () => {
      controller.abort();
      flight.current?.abort();
    };
  }, [session.actor.id, reload]);
  useEffect(() => {
    const controller = new AbortController();
    void getMySecurityEvents({ limit: pageSize }, { signal: controller.signal })
      .then((page) => {
        if (!controller.signal.aborted) setEvents(page);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setBlockErrors((previous) => ({
            ...previous,
            events: readErrorMessage(error),
          }));
      })
      .finally(() => {
        if (!controller.signal.aborted)
          setLoadingBlocks((previous) => ({ ...previous, events: false }));
      });
    return () => controller.abort();
  }, [session.actor.id, reload, pageSize]);
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setError("");
    setNotice("");
    const controller = new AbortController();
    flight.current = controller;
    try {
      await action(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setError(authErrorMessage(reason));
    } finally {
      locked.current = false;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  async function saveProfile(signal: AbortSignal) {
    if (!profile) return;
    let avatarID: string | null | undefined;
    if (avatarDraft instanceof File) {
      const uploaded = await uploadMyAvatar({}, avatarDraft, { signal });
      if (signal.aborted) return;
      if (!uploaded.id) throw new Error("头像上传回执不完整，请重试。");
      avatarID = uploaded.id;
    } else if (avatarDraft === "default") avatarID = null;
    const body = {
      expected_revision: profile.revision,
      display_name: name.trim(),
      bio: bio.trim(),
    };
    const updated = await updateMe(body, {
      signal,
      data: {
        ...body,
        ...(avatarID !== undefined ? { avatar_asset_id: avatarID } : {}),
      },
    });
    const readBack = await getMe({ signal });
    if (signal.aborted) return;
    if (updated.revision !== readBack.revision) {
      setError("资料保存后又发生变化，请重新加载。");
      return;
    }
    if (
      avatarID !== undefined &&
      (readBack.avatar_asset_id || null) !== avatarID
    ) {
      throw new Error("头像保存后未读回相同结果，请重新加载后重试。");
    }
    if (avatarDraft !== null) {
      avatarStore.invalidatePrefix(`me:${session.actor.id}`);
    }
    setAvatarDraft(null);
    setProfile(readBack);
    void refreshPreferences(
      (current) =>
        current?.revision === body.expected_revision
          ? { ...current, revision: readBack.revision }
          : current,
      { revalidate: false },
    );
    setImpact(null);
    setOperation("");
    setName(readBack.display_name);
    setBio(readBack.bio ?? "");
    updateSession({ ...session, actor: readBack });
    setNotice("个人资料已保存并读回。");
    if (embedded && initialView === "profile") onClose();
    else setTab("home");
  }
  async function savePreferences(
    signal: AbortSignal,
    patch: Omit<API.PreferencesUpdateRequest, "expected_revision">,
  ) {
    const receipt = await patchPreferences(patch, signal);
    if (signal.aborted) return;
    if (patch.theme) setTheme(receipt.theme);
    if (patch.prompt_suffix !== undefined) setSuffixDraft(undefined);
    const p = await getMe({ signal });
    if (signal.aborted) return;
    setProfile(p);
    updateSession({ ...session, actor: p });
    setNotice("偏好已保存。");
  }
  function refresh() {
    if (avatarDraft !== null) {
      avatarStore.invalidatePrefix(`me:${session.actor.id}`);
    }
    setAvatarDraft(null);
    setImpact(null);
    setOperation("");
    setCode("");
    setPassword("");
    setConsent(false);
    setError("");
    setNotice("");
    setLoadingBlocks({
      profile: true,
      sessions: true,
      events: true,
    });
    setBlockErrors({});
    setSuffixDraft(undefined);
    void refreshPreferences();
    setReload((n) => n + 1);
  }
  const title =
    (
      {
        home: "账号设置",
        profile: "编辑资料",
        theme: "主题模式",
        background: "画布背景",
        logout: "退出登录",
        security: "账号安全",
        password: "修改密码",
        preferences: "创作偏好",
        deletion: "注销账号",
      } as Record<string, string>
    )[tab] ?? "账号设置";
  const busy = pending;
  const row = (label: string, value: string, view: string) => (
    <Item asChild>
      <Button
        variant="ghost"
        size="lg"
        type="button"
        disabled={busy}
        onClick={() => setTab(view)}
      >
        <ItemContent>
          <ItemTitle>{label}</ItemTitle>
        </ItemContent>
        <ItemActions>
          {value && <ItemDescription>{value}</ItemDescription>}
          <ChevronRight aria-hidden="true" data-icon="inline-end" />
        </ItemActions>
      </Button>
    </Item>
  );
  return (
    <section className="flex w-full min-w-0 flex-col gap-5" aria-busy={busy}>
      {(!inline || tab !== "home") && (
        <div className="flex h-8 items-center gap-2 pr-8">
          {tab !== "home" && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={tab === "password" ? "返回账号安全" : "返回账号设置"}
              disabled={busy}
              onClick={() => {
                setError("");
                if (avatarDraft !== null) {
                  avatarStore.invalidatePrefix(`me:${session.actor.id}`);
                }
                setAvatarDraft(null);
                if (profile) {
                  setName(profile.display_name);
                  setBio(profile.bio ?? "");
                }
                setTab(tab === "password" ? "security" : "home");
              }}
            >
              <ArrowLeft />
            </Button>
          )}
          {!embedded && !inline && tab === "home" && (
            <Button variant="ghost" size="icon" asChild>
              <Link href="/account" aria-label="返回个人空间">
                <ArrowLeft />
              </Link>
            </Button>
          )}
          {embedded ? (
            <DialogTitle>{title}</DialogTitle>
          ) : (
            <Typeset as="h1" className="text-base font-medium">
              {title}
            </Typeset>
          )}
        </div>
      )}
      <div className="flex flex-col gap-5">
        {error ? (
          <FeedbackToast
            message={error}
            tone="error"
            action={{
              label: "重新加载",
              onClick: () => {
                if (!pending) refresh();
              },
            }}
            onDismiss={() => setError("")}
          />
        ) : null}
        {notice ? <FeedbackToast message={notice} tone="info" /> : null}
        {tab === "home" ? (
          loadingBlocks.profile || loadingPreferences ? (
            <SettingsSkeleton />
          ) : blockErrors.profile || preferenceError ? (
            <ContentState
              state="error"
              title="账号设置暂时无法读取"
              description={
                blockErrors.profile || readErrorMessage(preferenceError)
              }
              actions={<Button onClick={refresh}>重试</Button>}
            />
          ) : profile ? (
            <>
              <Item variant="muted">
                <ItemMedia>
                  <BoundAvatar
                    assetID={profile.avatar_asset_id}
                    cacheKey={`me:${session.actor.id}`}
                    label={profile.display_name}
                    load={(signal) => getMyAvatar({ signal })}
                    size="compact"
                  />
                </ItemMedia>
                <ItemContent className="min-w-32">
                  <ItemTitle className="wrap-anywhere">
                    {profile.display_name}
                  </ItemTitle>
                  <ItemDescription className="wrap-anywhere">
                    {profile.email}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {inline && <ProfileShare actorId={session.actor.id} />}
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setName(profile.display_name);
                      setBio(profile.bio ?? "");
                      setTab("profile");
                    }}
                  >
                    编辑资料
                  </Button>
                </ItemActions>
              </Item>
              <ItemGroup>
                {row(
                  "主题模式",
                  (
                    {
                      light: "浅色",
                      dark: "深色",
                      system: "跟随系统",
                    } as Record<string, string>
                  )[theme] ?? "深色",
                  "theme",
                )}
                {row(
                  "画布背景",
                  { dots: "点阵", lines: "网格", blank: "无背景" }[background],
                  "background",
                )}
                <Separator />
                {row("账号安全", "", "security")}
              </ItemGroup>
              <Separator />
              <div className="flex items-center justify-between gap-2">
                <Button variant="ghost" onClick={() => setTab("logout")}>
                  退出登录
                </Button>
                <div className="flex gap-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="更多账号设置"
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuGroup>
                        {[
                          ["preferences", "创作偏好"],
                          ["deletion", "注销账号"],
                        ].map(([view, label]) => (
                          <DropdownMenuItem
                            key={view}
                            onSelect={() => setTab(view)}
                          >
                            {label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {embedded && (
                    <Button className="min-w-20" onClick={onClose}>
                      完成
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : null
        ) : tab === "theme" || tab === "background" ? (
          <>
            <ToggleGroup
              type="single"
              orientation="vertical"
              className="w-full"
              aria-label={title}
              value={tab === "theme" ? theme : background}
              disabled={busy || !preferences}
              onValueChange={(value) => {
                if (!value) return;
                if (tab === "theme")
                  void run(async (signal) => {
                    await savePreferences(signal, { theme: value });
                    if (!signal.aborted) setTab("home");
                  });
                else if (
                  value === "dots" ||
                  value === "lines" ||
                  value === "blank"
                ) {
                  void run(async (signal) => {
                    await savePreferences(signal, { canvas_background: value });
                    if (!signal.aborted) setTab("home");
                  });
                }
              }}
            >
              {(tab === "theme"
                ? [
                    ["light", "浅色"],
                    ["dark", "深色"],
                    ["system", "跟随系统"],
                  ]
                : [
                    ["dots", "点阵"],
                    ["lines", "网格"],
                    ["blank", "无背景"],
                  ]
              ).map(([value, label]) => (
                <ToggleGroupItem
                  className="w-full justify-between"
                  key={value}
                  value={value}
                >
                  {label}
                  {(tab === "theme" ? theme : background) === value && (
                    <Check data-icon="inline-end" />
                  )}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {pending && (
              <Typeset variant="muted" role="status">
                正在保存…
              </Typeset>
            )}
          </>
        ) : tab === "logout" ? (
          <>
            <Typeset variant="muted">退出后需要重新登录才能继续创作。</Typeset>
            <div className="flex justify-end gap-3">
              <Button
                variant="ghost"
                className="min-w-20"
                disabled={busy}
                onClick={() => setTab("home")}
              >
                取消
              </Button>
              <Button
                className="min-w-20"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await revokeSession(session);
                    onClose();
                    router.replace("/");
                  })
                }
              >
                {pending ? "正在退出…" : "退出登录"}
              </Button>
            </div>
          </>
        ) : tab === "profile" ? (
          loadingBlocks.profile ? (
            <SettingsSkeleton label="正在读取个人资料" />
          ) : blockErrors.profile ? (
            <ContentState
              className="min-h-40"
              state="error"
              title="个人资料暂时无法读取"
              description={blockErrors.profile}
              actions={<Button onClick={refresh}>重试</Button>}
            />
          ) : profile ? (
            <>
              <ProfileAvatarPicker
                assetID={profile.avatar_asset_id}
                cacheKey={`me:${session.actor.id}`}
                label={profile.display_name}
                value={avatarDraft}
                onChange={setAvatarDraft}
                disabled={pending}
              />
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(saveProfile);
                }}
              >
                <FieldGroup>
                  <Field data-disabled={pending}>
                    <FieldLabel htmlFor={`${formFieldId}-field-1`}>
                      <Typeset as="span">显示名</Typeset>
                    </FieldLabel>
                    <Input
                      id={`${formFieldId}-field-1`}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={pending}
                    />
                  </Field>
                  <Field data-disabled={pending}>
                    <FieldLabel htmlFor={`${formFieldId}-bio`}>
                      个人简介
                    </FieldLabel>
                    <Textarea
                      id={`${formFieldId}-bio`}
                      value={bio}
                      disabled={pending}
                      onChange={(e) => setBio(e.target.value)}
                      className="min-h-20 resize-y"
                      aria-invalid={Array.from(bio).length > 100}
                      aria-describedby={`${formFieldId}-bio-count`}
                      placeholder="介绍一下自己"
                    />
                    <Typeset
                      variant="caption"
                      id={`${formFieldId}-bio-count`}
                      className="text-right"
                    >
                      {Array.from(bio).length > 100
                        ? "简介不能超过100字 · "
                        : ""}
                      {Array.from(bio).length}/100
                    </Typeset>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formFieldId}-field-2`}>
                      <Typeset as="span">邮箱</Typeset>
                    </FieldLabel>
                    <Input
                      id={`${formFieldId}-field-2`}
                      value={profile.email}
                      readOnly
                      aria-describedby={`${formFieldId}-email-description`}
                    />
                    <FieldDescription id={`${formFieldId}-email-description`}>
                      此邮箱用于注册和登录，无法在编辑资料中修改。
                    </FieldDescription>
                  </Field>

                  <div className="flex justify-end gap-3">
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-w-20"
                      disabled={pending}
                      onClick={() => {
                        if (avatarDraft !== null) {
                          avatarStore.invalidatePrefix(
                            `me:${session.actor.id}`,
                          );
                        }
                        setAvatarDraft(null);
                        setName(profile.display_name);
                        setBio(profile.bio ?? "");
                        if (embedded && initialView === "profile") onClose();
                        else setTab("home");
                      }}
                    >
                      取消
                    </Button>
                    <Button
                      className="min-w-20"
                      disabled={
                        pending ||
                        Array.from(bio).length > 100 ||
                        Array.from(name.trim()).length < 1 ||
                        Array.from(name.trim()).length > 32
                      }
                    >
                      {pending ? "正在保存…" : "保存资料"}
                    </Button>
                  </div>
                </FieldGroup>
              </form>
            </>
          ) : null
        ) : tab === "preferences" ? (
          loadingPreferences ? (
            <ContentState
              className="min-h-40"
              state="loading"
              title="正在读取创作偏好"
            />
          ) : preferenceError ? (
            <ContentState
              className="min-h-40"
              state="error"
              title="创作偏好暂时无法读取"
              description={readErrorMessage(preferenceError)}
              actions={<Button onClick={refresh}>重试</Button>}
            />
          ) : preferences ? (
            <>
              <Typeset as="h2">创作偏好</Typeset>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run((signal) =>
                    savePreferences(signal, { prompt_suffix: suffix }),
                  );
                }}
              >
                <FieldGroup>
                  <Field data-disabled={pending}>
                    <FieldLabel htmlFor={`${formFieldId}-field-4`}>
                      <Typeset as="span">新草稿提示词后缀</Typeset>
                    </FieldLabel>
                    <Textarea
                      id={`${formFieldId}-field-4`}
                      value={suffix}
                      onChange={(e) => setSuffixDraft(e.target.value)}
                      disabled={pending}
                    />
                  </Field>
                  <Typeset>保存不会覆盖已有草稿。</Typeset>
                  <Button
                    className="w-fit self-end"
                    disabled={
                      pending ||
                      !preferences ||
                      Array.from(suffix).length > 2000
                    }
                  >
                    保存偏好
                  </Button>
                </FieldGroup>
              </form>
            </>
          ) : null
        ) : tab === "password" ? (
          <PasswordChange
            onPendingChange={setPending}
            onCancel={() => setTab("security")}
            onSuccess={(current) => {
              updateSession(current);
              refresh();
              setTab("security");
              setNotice("密码已更新，其他设备已退出。");
            }}
          />
        ) : tab === "security" ? (
          <>
            {row("修改密码", "", "password")}
            <Typeset as="h3" className="mt-6">
              登录设备
            </Typeset>
            {loadingBlocks.sessions ? (
              <ContentState
                className="min-h-40"
                state="loading"
                title="正在读取登录设备"
              />
            ) : blockErrors.sessions ? (
              <ContentState
                className="min-h-40"
                state="error"
                title="登录设备暂时无法读取"
                description={blockErrors.sessions}
                actions={<Button onClick={refresh}>重试读取设备</Button>}
              />
            ) : sessions.length === 0 ? (
              <ContentState className="min-h-40" title="暂无登录设备" />
            ) : null}
            {!loadingBlocks.sessions &&
              !blockErrors.sessions &&
              sessions.map((item) => (
                <div
                  className="my-3 grid gap-2 rounded-lg bg-muted/50 p-4"
                  key={item.id}
                >
                  <Typeset>
                    {item.current ? "当前设备 · " : ""}
                    {item.device_summary?.trim() ||
                      (Number.isFinite(Date.parse(item.created_at))
                        ? `登录于 ${new Date(item.created_at).toLocaleString("zh-CN")}`
                        : "设备摘要不可用")}
                  </Typeset>
                  <Typeset>
                    最近活跃：
                    {new Date(item.last_active_at).toLocaleString("zh-CN")}
                  </Typeset>
                  <Button
                    className="w-fit justify-self-end"
                    variant="secondary"
                    disabled={pending}
                    onClick={() =>
                      void run(async (signal) => {
                        if (item.id === session.session_id) {
                          await revokeSession(session);
                          return;
                        }
                        await deleteSession({ id: item.id }, { signal });
                        if (!signal.aborted) refresh();
                      })
                    }
                  >
                    退出此设备
                  </Button>
                </div>
              ))}
            <Button
              variant="outline"
              disabled={
                pending ||
                loadingBlocks.sessions ||
                !!blockErrors.sessions ||
                sessions.length === 0
              }
              onClick={() =>
                void run(async (signal) => {
                  await revokeOtherSessions({ signal });
                  if (!signal.aborted) refresh();
                })
              }
            >
              退出其他设备
            </Button>
            <Typeset as="h3" className="mt-6">
              本人安全活动
            </Typeset>
            {loadingBlocks.events ? (
              <ContentState
                className="min-h-40"
                state="loading"
                title="正在读取安全活动"
              />
            ) : blockErrors.events ? (
              <ContentState
                className="min-h-40"
                state="error"
                title="安全活动暂时无法读取"
                description={blockErrors.events}
                actions={<Button onClick={refresh}>重试安全活动</Button>}
              />
            ) : null}
            {loadingBlocks.events || blockErrors.events ? null : events?.items
                .length === 0 ? (
              <ContentState className="min-h-40" title="暂无安全活动" />
            ) : (
              events?.items.map((item) => (
                <Typeset variant="body" key={item.id} className="my-2">
                  {item.action} · {item.result} ·{" "}
                  {new Date(item.created_at).toLocaleString("zh-CN")}
                </Typeset>
              ))
            )}
            <PageSizeSelect
              value={pageSize}
              label="安全活动每页数量"
              onChange={(size) => {
                setEvents(null);
                setLoadingBlocks((previous) => ({ ...previous, events: true }));
                setBlockErrors((previous) => ({
                  ...previous,
                  events: undefined,
                }));
                setPageSize(size);
              }}
              disabled={pending || loadingBlocks.events}
            />
            {!loadingBlocks.events &&
            !blockErrors.events &&
            events?.next_cursor ? (
              <Button
                variant="outline"
                disabled={pending}
                onClick={() =>
                  void run(async (signal) => {
                    const next = await getMySecurityEvents(
                      { cursor: events.next_cursor!, limit: pageSize },
                      { signal },
                    );
                    if (!signal.aborted)
                      setEvents({
                        ...next,
                        items: [...events.items, ...next.items],
                      });
                  })
                }
              >
                加载更多活动
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <Typeset as="h2">注销账号</Typeset>
            <Typeset>
              确认后立即无法登录，资料、邮箱占位、作品和作者引用保留。团队成员资格与会话立即撤销，不自动转移资源。
            </Typeset>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() =>
                void run(async (signal) => {
                  const result = await previewAccountDeletion({ signal });
                  if (!signal.aborted) {
                    setImpact(result);
                    setOperation("");
                    setConsent(false);
                  }
                })
              }
            >
              检查注销影响
            </Button>
            {impact ? (
              <>
                {impact.blocking_duties.length ? (
                  <DeletionDuties
                    duties={impact.blocking_duties}
                    onClose={onClose}
                  />
                ) : (
                  <>
                    <Typeset>
                      关联团队：{impact.team_ids.length}；策略：
                      {impact.policy_version}
                    </Typeset>
                    <Field data-disabled={pending}>
                      <FieldLabel htmlFor={`${formFieldId}-field-5`}>
                        <Typeset as="span">当前密码</Typeset>
                      </FieldLabel>
                      <Input
                        id={`${formFieldId}-field-5`}
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={pending}
                      />
                    </Field>
                    <Button
                      variant="outline"
                      disabled={pending || !password || Boolean(operation)}
                      onClick={() =>
                        void run(async (signal) => {
                          await reauthenticate({ password }, { signal });
                          const result = requireAccepted(
                            await startAccountDeletion({ signal }),
                          );
                          if (!signal.aborted) {
                            setPassword("");
                            setOperation(result.operation_id);
                            setNotice(
                              "验证码请求已受理，不代表邮件已送达。请在 10 分钟内输入验证码；密码复验有效期为 5 分钟。",
                            );
                          }
                        })
                      }
                    >
                      验证密码并发送验证码
                    </Button>
                    {operation ? (
                      <>
                        <Field data-disabled={pending}>
                          <FieldLabel htmlFor={`${formFieldId}-field-6`}>
                            <Typeset as="span">邮箱验证码</Typeset>
                          </FieldLabel>
                          <Input
                            id={`${formFieldId}-field-6`}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            value={code}
                            onChange={(e) => setCode(e.target.value)}
                            disabled={pending}
                          />
                        </Field>
                        <Field
                          className="my-4"
                          data-disabled={pending}
                          orientation="horizontal"
                        >
                          <Checkbox
                            id={`${formFieldId}-field-7`}
                            checked={consent}
                            onCheckedChange={(v) => setConsent(v === true)}
                            disabled={pending}
                          />
                          <FieldLabel htmlFor={`${formFieldId}-field-7`}>
                            <Typeset as="span">
                              我确认立即注销，理解资料与作品保留
                            </Typeset>
                          </FieldLabel>
                        </Field>
                        <Button
                          variant="destructive"
                          disabled={
                            pending || !consent || !/^\d{6}$/.test(code)
                          }
                          onClick={() =>
                            void run(async (signal) => {
                              await confirmAccountDeletion(
                                {
                                  expected_revision: impact.revision,
                                  operation_id: operation,
                                  code,
                                  policy_version: impact.policy_version,
                                },
                                { signal },
                              );
                              if (!signal.aborted) {
                                await clearPrivateSession();
                                router.replace("/login");
                              }
                            })
                          }
                        >
                          确认注销账号
                        </Button>
                      </>
                    ) : null}
                  </>
                )}
              </>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
export function AccountPage() {
  return (
    <PageLayout screen="account">
      <div className="w-full max-w-lg">
        <Settings />
      </div>
    </PageLayout>
  );
}
