"use client";
import { Toolbar } from "@/components/ui/toolbar";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Separator } from "@/components/ui/separator";
import { ButtonGroup } from "@/components/ui/button-group";
import { requiresPlatformAdmin } from "@/components/layout/routes";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import { IconAction } from "@/components/ui/icon-action";
import {
  Eye,
  Pencil,
  Search,
  FunnelX,
  SlidersHorizontal,
  RefreshCw,
  CircleCheck,
  Ban,
} from "lucide-react";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { PlatformTeamTakeover } from "./platform-team-takeover";
import { PlatformTeamInvitations } from "./platform-team-invitations";
import { Field, FieldLabel } from "@/components/ui/field";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SelectionBar } from "@/components/governance/admin-layout";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import {
  Sheet,
  SheetHeader,
  SheetTitle,
  SheetContent,
} from "@/components/ui/sheet";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Badge } from "@/components/ui/badge";
import { useIsMobile } from "@/hooks/use-mobile";
import { useSession } from "@/components/auth/session";
import { useBatchOperation } from "@/components/governance/use-batch-operation";
import { BatchDialog } from "@/components/governance/batch-dialog";
import { teamBatchAction } from "./team-batch-actions";
import {
  platformSettings,
  updatePlatformSettings,
  platformTeams,
  platformTeam,
  updatePlatformTeam,
  platformTeamAvatar,
  suspendPlatformTeam,
  restorePlatformTeam,
  createPlatformTeamInvitation,
} from "@/api/identity";
import { useReadBoundary } from "@/components/governance/use-read-boundary";
import { AvatarEditor } from "@/components/account/avatar-editor";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { authErrorMessage } from "@/components/auth/contracts";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { refreshSpacePermissions } from "@/components/spaces/space-context";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

export function PlatformTeamsPage() {
  const session = useSession();
  if (
    requiresPlatformAdmin("platform/teams") &&
    !isPlatformAdmin(session.actor.platform_role)
  )
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="此页面仅向平台管理员开放。"
      />
    );
  return <TeamAdministration key={session.actor.id} />;
}

function TeamCreationPolicy({
  reload,
  locked,
  onAction,
}: {
  reload: number;
  locked: boolean;
  onAction: (action: ConfirmAction) => void;
}) {
  const settings = useInsightRead(
    "team-creation",
    (signal) => platformSettings({ signal }),
    reload,
  );
  const enabled = settings.data?.team_creation_enabled;
  const revision = settings.data?.revision;
  if (settings.pending && !settings.data)
    return (
      <span role="status" className="text-sm text-muted-foreground">
        正在读取建队设置
      </span>
    );
  if (settings.error || !revision || typeof enabled !== "boolean") {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="重试读取自助建队设置"
        disabled={locked || settings.pending}
        onClick={settings.refresh}
      >
        <RefreshCw /> 重试建队设置
      </Button>
    );
  }
  return (
    <FieldLabel className="w-auto shrink-0 gap-2 whitespace-nowrap">
      自助建队
      <Switch
        aria-label="自助建队"
        checked={enabled}
        disabled={locked || settings.pending}
        onCheckedChange={(next) =>
          onAction({
            title: next ? "开放自助建队" : "关闭自助建队",
            effect: next
              ? "允许用户从个人空间创建团队。"
              : "暂停用户自行创建团队，已有团队不受影响。",
            reason: true,
            successMessage: next ? "已开放自助建队" : "已关闭自助建队",
            run: async (reason, signal) => {
              await updatePlatformSettings(
                {
                  team_creation_enabled: next,
                  expected_revision: revision,
                  reason,
                },
                { signal },
              );
              if (!signal.aborted) await refreshSpacePermissions();
            },
          })
        }
      />
    </FieldLabel>
  );
}

function TeamAdministration() {
  const mobile = useIsMobile();
  const [selected, setSelected] = useState<API.PlatformTeam[]>([]);
  const [cursors, setCursors] = useState<string[]>([""]);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterGovernance, setFilterGovernance] = useState("all");
  const filterId = useId();
  const [reload, setReload] = useState(0);
  const { registerResultTrigger, ...batch } =
    useBatchOperation<API.PlatformTeam>((ids) => {
      setSelected((rows) => rows.filter((r) => !ids.includes(r.id!)));
    });
  const avatarDeferred = useRef<{
    resolve: () => void;
    reject: (e: Error) => void;
  } | null>(null);
  const selectionGeneration = useRef(0);
  const [selection, setSelection] = useState(0);
  const [page, setPage] = useState<API.PlatformTeamPage | null>(null);
  const [teamView, setTeamView] = useState<"detail" | "edit">("detail");
  const editTriggerID = useRef("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [team, setTeam] = useState<API.PlatformTeam | null>(null);
  const [filters, setFilters] = useState<API.platformTeamsParams>({
    limit: 20,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const clearDetail = useCallback(() => {
    const generation = ++selectionGeneration.current;
    avatarDeferred.current?.reject(new Error("团队选择已变化，已取消头像保存"));
    avatarDeferred.current = null;
    setAction(null);
    setTeam(null);
    setSelection(generation);
    return generation;
  }, [setAction, setTeam, setSelection]);
  const appliedAdvancedCount =
    Number(Boolean(filters.administrator_id)) +
    Number(Boolean(filters.id)) +
    Number(filters.governance_blocked !== undefined);
  function applyFilters(next: API.platformTeamsParams) {
    setPage(null);
    setError("");
    clearDetail();
    setSelected([]);
    setCursors([""]);
    setLoading(true);
    setFilters(next);
  }
  const read = useReadBoundary(`${JSON.stringify(filters)}:${reload}`);
  useEffect(() => {
    const c = new AbortController();
    platformTeams(
      { ...filters, limit: pageSize, cursor: cursors.at(-1) || undefined },
      { signal: c.signal },
    )
      .then((p) => {
        if (!c.signal.aborted) {
          setPage(p);
          setError("");
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setPage(null);
          clearDetail();
          setError(readErrorMessage(e));
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [filters, reload, clearDetail, cursors, pageSize]);
  async function refresh() {
    if (team?.id) {
      try {
        await read(
          (signal) => platformTeam({ id: team.id! }, { signal }),
          (t) => {
            if (selectionGeneration.current !== selection) return;
            setTeam(t);
            setName(t.name ?? "");
          },
        );
      } catch (e) {
        clearDetail();
        setError(authErrorMessage(e));
      }
    }
    setReload((n) => n + 1);
  }
  const locked = pending || loading || batch.busy || batch.unresolved;
  async function inspect(
    t: API.PlatformTeam,
    view: "detail" | "edit" = "detail",
  ) {
    const generation = clearDetail();
    setPending(true);
    try {
      await read(
        (signal) => platformTeam({ id: t.id! }, { signal }),
        (detail) => {
          if (selectionGeneration.current !== generation) return;
          setTeamView(view);
          setTeam(detail);
          setName(detail.name ?? "");
        },
      );
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setPending(false);
    }
  }
  const statusLabels: Record<string, string> = {
    active: "正常",
    suspended: "已停用",
    archived: "已归档",
  };
  const columns: DataTableColumn<API.PlatformTeam>[] = [
    {
      id: "name",
      header: "团队",
      cell: ({ row }) => {
        const teamName = row.original.name?.trim() || "团队";
        return (
          <div className="flex min-w-0 items-center gap-3 text-left">
            <Avatar className="size-9" aria-hidden="true">
              <AvatarImage
                src={row.original.avatar_url || undefined}
                alt={teamName}
              />
              <AvatarFallback>
                {Array.from(teamName)[0]?.toLocaleUpperCase() || "织"}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="break-words whitespace-normal">
                {row.original.name}
              </span>
              {mobile ? (
                <span className="text-xs text-muted-foreground">
                  {row.original.member_count ?? 0} 位成员
                </span>
              ) : null}
            </div>
          </div>
        );
      },
    },
    {
      id: "admins",
      header: "管理员",
      cell: ({ row }) => `${row.original.administrator_count ?? 0} 位管理员`,
    },
    {
      id: "members",
      header: "成员数",
      cell: ({ row }) => `${row.original.member_count ?? 0} 人`,
    },
    {
      id: "status",
      header: "状态",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          <Badge variant="secondary">
            {statusLabels[row.original.status ?? ""] ?? "未知"}
          </Badge>
          {row.original.governance_blocked ? (
            <Badge variant="outline">待接管</Badge>
          ) : null}
        </div>
      ),
    },
    {
      id: "created",
      header: "创建日期",
      cell: ({ row }) =>
        row.original.created_at
          ? new Date(row.original.created_at).toLocaleDateString()
          : "—",
    },
    {
      id: "actions",
      header: "操作",
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          <IconAction
            id={`${filterId}-edit-${row.original.id}`}
            disabled={locked}
            label={`编辑 ${row.original.name}`}
            icon={Pencil}
            aria-haspopup="dialog"
            onClick={(event) => {
              editTriggerID.current = event.currentTarget.id;
              void inspect(row.original, "edit");
            }}
          />
          <IconAction
            disabled={locked}
            onClick={() => void inspect(row.original)}
            icon={Eye}
            label={`查看 ${row.original.name}`}
          />
        </div>
      ),
    },
  ];
  if (batch.denied)
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="管理员权限或会话已失效，请重新登录后继续。"
      />
    );
  const profileEditor = team?.id ? (
    <>
      <AvatarEditor
        key={`${team.id}:${selection}`}
        assetID={team.avatar_asset_id}
        cacheKey={`platform-team:${team.id}`}
        load={(signal) => platformTeamAvatar({ id: team.id! }, { signal })}
        bind={(asset, signal) =>
          new Promise<void>((resolve, reject) => {
            if (signal.aborted || selectionGeneration.current !== selection) {
              reject(new Error("团队选择已变化"));
              return;
            }
            const deferred = { resolve, reject };
            avatarDeferred.current = deferred;
            signal.addEventListener(
              "abort",
              () => {
                if (avatarDeferred.current === deferred)
                  avatarDeferred.current = null;
                reject(new Error("已取消"));
              },
              { once: true },
            );
            setAction({
              title: `修改 ${team.name} 的头像`,
              effect: "修改公开团队资料，不取得团队内容访问权限。",
              reason: true,
              run: async (reason, proofSignal) => {
                if (
                  signal.aborted ||
                  proofSignal.aborted ||
                  selectionGeneration.current !== selection
                )
                  return;
                const body = {
                  expected_revision: team.revision,
                  reason,
                };
                await updatePlatformTeam({ id: team.id! }, body, {
                  signal: proofSignal,
                  data: { ...body, avatar_asset_id: asset },
                });
                if (
                  proofSignal.aborted ||
                  selectionGeneration.current !== selection
                )
                  return;
                await refresh();
                if (avatarDeferred.current === deferred)
                  avatarDeferred.current = null;
                resolve();
              },
            });
          })
        }
      />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setAction({
            title: "修改团队名称",
            effect: "修改团队元数据并通知团队管理员。",
            reason: true,
            run: (reason, signal) =>
              updatePlatformTeam(
                { id: team.id! },
                {
                  name: name.trim(),
                  expected_revision: team.revision,
                  reason,
                },
                { signal },
              ),
          });
        }}
      >
        <Field className="min-w-0 flex-1">
          <FieldLabel htmlFor={`${filterId}-team-name`}>团队名称</FieldLabel>
          <Input
            id={`${filterId}-team-name`}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Button disabled={!name.trim() || name.trim() === team.name}>
          保存名称
        </Button>
      </form>
    </>
  ) : null;
  return (
    <div className="admin-page">
      <h1 className="sr-only">平台团队</h1>
      <PageActionToolbar
        filters={
          <Collapsible asChild open={advanced} onOpenChange={setAdvanced}>
            <form
              aria-label="团队筛选"
              className="flex min-w-0 flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (locked) return;
                const data = new FormData(event.currentTarget);
                const next: Record<string, string | boolean> = {};
                for (const [key, value] of data) {
                  if (
                    typeof value === "string" &&
                    value.trim() &&
                    !(
                      ["status", "governance_blocked"].includes(key) &&
                      value === "all"
                    )
                  ) {
                    next[key] =
                      key === "governance_blocked"
                        ? value === "true"
                        : value.trim();
                  }
                }
                applyFilters(next);
              }}
              onReset={() => {
                setFilterStatus("all");
                setFilterGovernance("all");
                applyFilters({});
              }}
            >
              <Toolbar className="flex-wrap">
                <Input
                  name="search"
                  type="search"
                  autoComplete="off"
                  defaultValue={filters.search}
                  ref={searchInput}
                  aria-label="搜索团队名称"
                  placeholder="团队名称"
                  className="grow basis-44 sm:max-w-52"
                  disabled={locked}
                />
                <Select
                  name="status"
                  disabled={locked}
                  value={filterStatus}
                  onValueChange={setFilterStatus}
                >
                  <SelectTrigger aria-label="团队状态">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">全部状态</SelectItem>
                      {Object.entries(statusLabels).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>

                <ButtonGroup aria-label="筛选操作">
                  <CollapsibleTrigger asChild>
                    <IconAction
                      icon={SlidersHorizontal}
                      label={
                        advanced
                          ? "收起筛选"
                          : `更多筛选${appliedAdvancedCount ? `（${appliedAdvancedCount}）` : ""}`
                      }
                      variant={
                        advanced || appliedAdvancedCount
                          ? "secondary"
                          : "outline"
                      }
                    />
                  </CollapsibleTrigger>
                  <IconAction
                    variant="outline"
                    disabled={locked}
                    icon={Search}
                    label="查询"
                    type="submit"
                  />
                  <IconAction
                    type="reset"
                    variant="outline"
                    disabled={locked}
                    icon={FunnelX}
                    label="重置筛选"
                  />
                </ButtonGroup>
              </Toolbar>
              <CollapsibleContent
                forceMount
                hidden={!advanced}
                className="flex flex-col gap-3"
              >
                <Separator />
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor={`${filterId}-administrator`}>
                      团队管理员 ID
                    </FieldLabel>
                    <Input
                      id={`${filterId}-administrator`}
                      name="administrator_id"
                      defaultValue={filters.administrator_id}
                      disabled={locked}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${filterId}-team`}>
                      团队 ID
                    </FieldLabel>
                    <Input
                      id={`${filterId}-team`}
                      name="id"
                      defaultValue={filters.id}
                      disabled={locked}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${filterId}-governance`}>
                      治理状态
                    </FieldLabel>
                    <Select
                      name="governance_blocked"
                      disabled={locked}
                      value={filterGovernance}
                      onValueChange={setFilterGovernance}
                    >
                      <SelectTrigger
                        id={`${filterId}-governance`}
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="all">全部治理状态</SelectItem>
                          <SelectItem value="true">待接管</SelectItem>
                          <SelectItem value="false">正常</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              </CollapsibleContent>
            </form>
          </Collapsible>
        }
      />
      <PageActionToolbar label="团队管理工具栏" local={mobile}>
        <TeamCreationPolicy
          reload={reload}
          locked={locked}
          onAction={setAction}
        />
        <IconAction
          type="button"
          variant="outline"
          disabled={locked}
          onClick={() => {
            setLoading(true);
            setReload((n) => n + 1);
          }}
          icon={RefreshCw}
          label="刷新"
        />
      </PageActionToolbar>
      {error ? (
        <ContentState
          state="error"
          title="团队信息暂时无法读取"
          description={error}
          actions={
            <Button
              onClick={() => {
                setError("");
                setLoading(true);
                setReload((n) => n + 1);
              }}
            >
              重新读取
            </Button>
          }
        />
      ) : null}
      {loading && !page ? (
        <ContentState
          state="loading"
          loadingLayout="table"
          title="正在读取团队…"
        />
      ) : null}
      {page ? (
        <>
          <SelectionBar
            count={selected.length}
            total={page.items?.length ?? 0}
            disabled={locked}
            onClear={() => setSelected([])}
          >
            {(["restore", "suspend"] as const).map((kind) => (
              <IconAction
                icon={kind === "restore" ? CircleCheck : Ban}
                key={kind}
                variant="outline"
                disabled={locked}
                onClick={() =>
                  void batch.prepare(
                    selected,
                    teamBatchAction(kind, {
                      params: {
                        ...filters,
                        limit: pageSize,
                        cursor: cursors.at(-1) || undefined,
                      },
                      apply: (updated) => {
                        setPage(updated ?? null);
                        setError(updated ? "" : "操作已完成，请刷新列表。");
                      },
                    }),
                  )
                }
                label={kind === "restore" ? "恢复团队" : "停用团队"}
              />
            ))}
          </SelectionBar>
          <DataTable
            label="团队目录"
            columns={columns}
            data={page.items ?? []}
            emptyTitle="没有符合条件的团队"
            columnVisibility={{
              admins: !mobile,
              members: !mobile,
              created: !mobile,
            }}
            selection={{
              selected,
              onChange: setSelected,
              getLabel: (r) => r.name ?? "团队",
              pageLabel: "选择当前页全部团队",
              disabled: locked,
            }}
          />
          <ListPagination
            mode="cursor"
            label="团队分页"
            current={cursors.length}
            pageSize={pageSize}

            itemCount={page.items?.length ?? 0}
            hasNextPage={!!page.next_cursor}
            disabled={locked}
            onPageChange={(next) => {
              setSelected([]);
              clearDetail();
              setLoading(true);
              setCursors((v) =>
                next < v.length ? v.slice(0, -1) : [...v, page.next_cursor!],
              );
            }}
            onPageSizeChange={(size) => {
              setSelected([]);
              clearDetail();
              setLoading(true);
              setPageSize(size);
              setCursors([""]);
            }}
          />
        </>
      ) : null}
      {batch.showResult && !batch.open ? (
        <Button
          ref={registerResultTrigger}
          variant="outline"
          className="self-start"
          onClick={() => batch.setOpen(true)}
        >
          处理未完成的操作
        </Button>
      ) : null}
      <BatchDialog key={batch.generation} batch={batch} />
      <Dialog
        open={Boolean(team) && teamView === "edit"}
        onOpenChange={(open) => {
          if (!open) clearDetail();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[90dvh] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (
              document.getElementById(editTriggerID.current) ??
              searchInput.current
            )?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>编辑团队资料</DialogTitle>
          </DialogHeader>
          {profileEditor}
        </DialogContent>
      </Dialog>
      <Sheet
        open={Boolean(team) && teamView === "detail"}
        onOpenChange={(open) => {
          if (!open) clearDetail();
        }}
      >
        <SheetContent
          aria-describedby={undefined}
          className="admin-detail overflow-y-auto p-6 data-[side=right]:w-full data-[side=right]:sm:max-w-[560px]"
        >
          <SheetHeader className="p-0">
            <SheetTitle>团队详情</SheetTitle>
          </SheetHeader>

          {team?.id ? (
            <section className="flex min-w-0 flex-col gap-4">
              <h2 className="text-xl font-medium">{team.name}</h2>
              <p className="break-all">
                {team.id} · {statusLabels[team.status ?? ""] ?? team.status}
                {team.governance_blocked ? " · 治理冻结" : ""}
              </p>
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="outline">编辑团队资料</Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-4 pt-4">
                  {profileEditor}
                </CollapsibleContent>
              </Collapsible>
              <Button
                variant="outline"
                onClick={() =>
                  setAction({
                    title:
                      team.status === "suspended"
                        ? "恢复平台停用"
                        : "平台停用团队",
                    effect:
                      team.status === "suspended"
                        ? "恢复到停用前的启用或归档状态；治理冻结独立保留。"
                        : "团队访问和创作将被停用；资料与作品保留。",
                    reason: true,
                    run: (reason, signal) =>
                      (team.status === "suspended"
                        ? restorePlatformTeam
                        : suspendPlatformTeam)(
                        { id: team.id! },
                        { expected_revision: team.revision, reason },
                        { signal },
                      ),
                  })
                }
              >
                {team.status === "suspended" ? "恢复团队" : "停用团队"}
              </Button>
              {team.governance_blocked && (
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button variant="outline">所有权接管</Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pt-4">
                    <PlatformTeamTakeover
                      key={team.id}
                      team={team}
                      reload={reload}
                      onAction={setAction}
                    />
                  </CollapsibleContent>
                </Collapsible>
              )}
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="outline">管理邀请</Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-4 pt-4">
                  <form
                    className="grid gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setAction({
                        title: "平台邀请团队成员",
                        effect:
                          "邀请指定邮箱主动加入团队，平台操作者不会取得团队内容权限。",
                        reason: true,
                        run: async (reason, signal, requestID) => {
                          await createPlatformTeamInvitation(
                            { id: team.id! },
                            { email: email.trim(), team_role: role, reason },
                            {
                              signal,
                              headers: { "Idempotency-Key": requestID },
                            },
                          );
                        },
                      });
                    }}
                  >
                    <FieldLabel>
                      受邀邮箱
                      <Input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </FieldLabel>
                    <Select
                      value={role}
                      onValueChange={(value) => setRole(value)}
                    >
                      <SelectTrigger
                        aria-label="平台邀请团队角色"
                        className="max-w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="member">普通成员</SelectItem>
                          <SelectItem value="viewer">只读成员</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Button>发送团队邀请</Button>
                  </form>
                  <PlatformTeamInvitations
                    key={team.id}
                    teamID={team.id}
                    reload={reload}
                    onAction={setAction}
                  />
                </CollapsibleContent>
              </Collapsible>
              <Button variant="outline" onClick={clearDetail}>
                关闭团队详情
              </Button>
            </section>
          ) : null}
        </SheetContent>
      </Sheet>
      <Confirmation
        key={`${selection}:${action?.title ?? "closed"}`}
        action={action}
        onClose={() => {
          avatarDeferred.current?.reject(new Error("头像保存已取消"));
          avatarDeferred.current = null;
          setAction(null);
        }}
        onDone={refresh}
      />
    </div>
  );
}
