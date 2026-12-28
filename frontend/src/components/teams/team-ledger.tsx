"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { getTeamCredits, getTeamSecurityEvents } from "@/api/identity";
import {
  TableFilters,
  dateFields,
} from "@/components/governance/table-filters";
import { teamMemberOptions } from "./member-options";
import { TaskUsage } from "@/components/insights/task-usage";
import {
  notifyTeamCreditsChanged,
  useTeamCreditUpdates,
} from "@/components/billing/team-credit-updates";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { ContentState } from "@/components/layout/content-state";
import { DataTable } from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { useCursorPage } from "@/components/layout/use-cursor-page";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { teamRoleLabel, teamStatusLabel, isTeamManager } from "./team-labels";
import { creditActions } from "./member-credit-dialog";

const movements: Record<string, string> = {
  grant: "入账",
  freeze: "预占",
  release: "释放",
  settle: "结算",
  correction: "扣费更正",
};
const actions: Record<string, string> = {
  "team.created": "创建团队",
  "team.updated": "更新资料",
  "team.settings_changed": "更新邀请设置",
  "team.archived": "归档团队",
  "team.restored": "恢复团队",
  "member.role_changed": "调整身份",
  "member.suspend": "停用成员",
  "member.restore": "恢复成员",
  "member.remove": "移出成员",
  "member.left": "退出团队",
  "member.credit_takeover": "接管解除消费限制",
  "invitation.created": "发出邀请",
  "invitation.accepted": "接受邀请",
  "invitation.declined": "拒绝邀请",
  "invitation.revoked": "撤回邀请",
  "invitation.resent": "重发邀请",
  "authority.proposed": "发起交接",
  "authority.accepted": "接受交接",
  "authority.declined": "拒绝交接",
  "authority.cancelled": "撤销交接",
  "team.governance_blocked": "冻结团队治理",
  "team.platform_suspended": "平台停用团队",
  "team.platform_restored": "平台恢复团队",
  "team.platform_updated": "平台更新资料",
  ...Object.fromEntries(
    Object.entries(creditActions).map(([key, label]) => [
      "member.credit_" + key,
      label,
    ]),
  ),
};
function eventSummary(e: API.SecurityEventView) {
  const diff = e.safe_diff ?? {};
  if (diff.previous_status && diff.status)
    return (
      teamStatusLabel(diff.previous_status) +
      " → " +
      teamStatusLabel(diff.status)
    );
  if (diff.invitation_enabled != null)
    return diff.invitation_enabled === "true" ? "允许邀请" : "关闭邀请";
  if (diff.previous_role && diff.role)
    return teamRoleLabel(diff.previous_role) + " → " + teamRoleLabel(diff.role);
  const changes: string[] = [];
  if (
    diff.previous_ceiling &&
    diff.ceiling &&
    diff.previous_ceiling !== diff.ceiling
  ) {
    const limit = (v: string) => (v === "unlimited" ? "不限额" : v + " 积分");
    changes.push(limit(diff.previous_ceiling) + " → " + limit(diff.ceiling));
  }
  if (diff.previous_paused !== diff.paused)
    changes.push(diff.paused === "true" ? "正常 → 暂停" : "暂停 → 正常");
  return changes.join(" · ") || null;
}
function shortID(id?: string) {
  return id ? id.slice(0, 8) : "—";
}
function MobileEntryTime({ value }: { value: string }) {
  return (
    <time
      dateTime={value}
      className="block max-w-28 text-xs whitespace-normal text-muted-foreground md:hidden"
    >
      {new Date(value).toLocaleString()}
    </time>
  );
}
function CreditSummary({
  page,
  team,
}: {
  page: API.TeamCreditView;
  team: API.TeamView;
}) {
  const m = page.members[0];
  const stats = page.manager
    ? [
        ["团队可用积分", page.available],
        ["团队预占", page.held],
      ]
    : [
        ["我可用的积分", page.available],
        ["累计已用", m?.spent],
        ["预占", page.held],
        ["累计上限", m?.ceiling ?? "不限额"],
      ];
  return (
    <div>
      <dl className="flex flex-wrap gap-x-10 gap-y-4">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {!page.manager &&
        (m?.paused || team.role === "viewer" || team.status === "archived") && (
          <p className="mt-2 text-sm text-muted-foreground">
            {team.status === "archived"
              ? "团队已归档，仅可查看。"
              : team.role === "viewer"
                ? "只读成员不可消费。"
                : "已暂停消费，仍可编辑团队内容。"}
          </p>
        )}
    </div>
  );
}

type Props = { team: API.TeamView; reload: number; events?: boolean };
export function TeamLedger({ team, reload, events = false }: Props) {
  const manager = isTeamManager(team.role);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [size, setSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [analytics, setAnalytics] = useState(false);
  const { cursor, current, changePage, reset } = useCursorPage();
  const key = JSON.stringify([
    team.id,
    team.membership_revision,
    team.role,
    events,
  ]);
  const directory = useInsightRead(
    key,
    async (signal) => (manager ? teamMemberOptions(team.id, signal) : null),
    reload,
  );
  const members = directory.data ?? [];
  const name = (id: string) =>
    members.find((m) => m.user_id === id)?.display_name ?? shortID(id);
  const read = useInsightRead(
    JSON.stringify([key, filters, size, cursor]),
    async (signal) => {
      const params = {
        id: team.id,
        ...filters,
        limit: size,
        cursor: cursor ?? undefined,
      };
      return events
        ? { events: await getTeamSecurityEvents(params, { signal }) }
        : { credits: await getTeamCredits(params, { signal }) };
    },
    reload,
  );
  useTeamCreditUpdates(events ? undefined : team.id, read.refresh);
  const refresh = events
    ? read.refresh
    : () => notifyTeamCreditsChanged(team.id);
  const credits = read.data?.credits,
    log = read.data?.events;
  const next = credits?.next_cursor ?? log?.next_cursor;
  const title = events ? "操作记录" : "积分流水";
  return (
    <section
      aria-label={events ? title : "团队积分"}
      className="grid min-w-0 gap-4"
    >
      {credits && (
        <div className="flex items-start justify-between gap-2">
          <CreditSummary page={credits} team={team} />
          {!manager && (
            <IconAction
              label="刷新我的积分"
              icon={RefreshCw}
              onClick={refresh}
            />
          )}
        </div>
      )}
      {manager && (
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-medium">{title}</h3>
          <PageActionToolbar
            local
            label={title + "操作"}
            filters={
              <TableFilters
                fields={
                  events
                    ? dateFields
                    : [
                        {
                          key: "user_id",
                          label: "成员",
                          options: members.map(
                            (m) => [m.user_id, m.display_name] as const,
                          ),
                        },
                        { key: "project_id", label: "项目 ID" },
                        { key: "request_id", label: "任务 ID" },
                        ...dateFields,
                      ]
                }
                onApply={(q) => {
                  reset();
                  setFilters(q);
                }}
              />
            }
          >
            {!events && (
              <Button
                variant="outline"
                aria-expanded={analytics}
                onClick={() => setAnalytics((v) => !v)}
              >
                {analytics ? "收起分析" : "用量分析"}
              </Button>
            )}
            <IconAction
              label={"刷新" + title}
              icon={RefreshCw}
              onClick={() => {
                reset();
                refresh();
              }}
            />
          </PageActionToolbar>
        </div>
      )}
      {analytics && manager && !events && <TaskUsage teamID={team.id} />}
      {read.error ? (
        <ContentState
          state="error"
          title={
            read.error === "forbidden"
              ? "当前身份无法访问"
              : title + "暂时无法读取"
          }
          actions={
            <Button variant="outline" onClick={refresh}>
              重试
            </Button>
          }
        />
      ) : read.pending ? (
        <ContentState state="loading" title={"正在读取" + title} />
      ) : null}
      {log && manager && (
        <DataTable
          label="团队操作记录"
          data={log.items}
          getRowId={(e) => e.id}
          emptyTitle="暂无操作记录"
          columns={[
            {
              id: "time",
              header: "时间",
              meta: { hideOnMobile: true },
              cell: ({ row: { original: e } }) =>
                new Date(e.created_at).toLocaleString(),
            },
            {
              id: "actor",
              header: "操作人 / 对象",
              cell: ({ row: { original: e } }) => (
                <div title={e.actor_id}>
                  {name(e.actor_id)}
                  {e.target_user_id && (
                    <div
                      className="text-xs text-muted-foreground"
                      title={e.target_user_id}
                    >
                      {name(e.target_user_id)}
                    </div>
                  )}
                  <MobileEntryTime value={e.created_at} />
                </div>
              ),
            },
            {
              id: "action",
              header: "操作",
              cell: ({ row: { original: e } }) => (
                <div className="whitespace-normal">
                  {actions[e.action] ?? e.action}
                  <p className="text-xs text-muted-foreground">
                    {eventSummary(e)}
                  </p>
                </div>
              ),
            },
            {
              id: "result",
              header: "结果",
              cell: ({ row: { original: e } }) => (
                <div className="max-w-60 break-words whitespace-normal">
                  {e.result === "success" ? "成功" : "失败"}
                  {e.reason && (
                    <p className="text-xs text-muted-foreground">{e.reason}</p>
                  )}
                </div>
              ),
            },
          ]}
        />
      )}
      {credits?.manager && manager && (
        <DataTable
          label={title}
          data={credits.entries}
          getRowId={(e) => e.id}
          emptyTitle="暂无积分流水"
          columns={[
            {
              id: "time",
              header: "时间",
              meta: { hideOnMobile: true },
              cell: ({ row: { original: e } }) =>
                new Date(e.created_at).toLocaleString(),
            },
            {
              id: "member",
              header: "成员",
              cell: ({ row: { original: e } }) => (
                <div className="max-w-28 break-words whitespace-normal md:max-w-48">
                  <span title={e.user_id}>
                    {e.kind === "grant" ? "平台发放" : name(e.user_id)}
                  </span>
                  <MobileEntryTime value={e.created_at} />
                </div>
              ),
            },
            {
              id: "kind",
              header: "变动",
              cell: ({ row: { original: e } }) => movements[e.kind] ?? e.kind,
            },
            {
              id: "amount",
              header: "积分",
              meta: { align: "right" },
              cell: ({ row: { original: e } }) => (
                <span className="tabular-nums">
                  {e.kind === "settle" ? e.spent_delta : e.available_delta}
                </span>
              ),
            },
            {
              id: "request",
              header: "项目 / 任务",
              cell: ({ row: { original: e } }) =>
                e.request_id ? (
                  <Collapsible className="max-w-20 md:max-w-48">
                    <CollapsibleTrigger asChild>
                      <Button
                        variant="link"
                        size="sm"
                        className="px-0"
                        aria-label={"查看项目和任务 " + shortID(e.request_id)}
                      >
                        {shortID(e.request_id)}
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-1 text-xs break-all whitespace-normal select-text">
                      项目 {e.project_id ?? "—"}
                      <br />
                      任务 {e.request_id}
                    </CollapsibleContent>
                  </Collapsible>
                ) : (
                  "—"
                ),
            },
          ]}
        />
      )}
      {manager && read.data && (
        <ListPagination
          mode="cursor"
          label={title + "分页"}
          current={current}
          pageSize={size}
          itemCount={credits?.entries.length ?? log?.items.length ?? 0}
          hasNextPage={Boolean(next)}
          pending={read.pending}
          onPageChange={(page) =>
            changePage(page, next ?? undefined, log?.first_cursor)
          }
          onPageSizeChange={(v) => {
            setSize(v);
            reset();
          }}
        />
      )}
    </section>
  );
}
