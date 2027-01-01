"use client";
import { Typeset } from "@/components/ui/typeset";
import { Button } from "@/components/ui/button";
import {
  ChevronRight,
  Box,
  Network,
  Route,
  Server,
  UserRound,
  CheckCircle2,
} from "lucide-react";
import useSWR, { type SWRResponse } from "swr";
import { inspectGateway, listGatewayTraffic } from "@/api/aiGateway";
import { getSessionGeneration } from "@/lib/request";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import {
  Decision,
  Identifier,
  Status,
  ValueList,
  label,
  originNames,
  duration,
  short,
  count,
  stamp,
  Retry,
  strategy,
} from "./presentation";

const failures: Record<string, string> = {
  provider_rate_limited: "上游限流",
  provider_connect_failed: "连接失败",
  provider_auth_failed: "上游鉴权失败",
  provider_auth_rejected: "上游拒绝授权",
  gateway_circuit_open: "上游熔断",
  provider_unavailable: "上游不可用",
  provider_network_error: "连接异常",
  ai_result_unknown: "结果待核对",
  not_sent: "未发送",
  provider_quota_exceeded: "上游额度不足",
  provider_quota_exhausted: "上游额度不足",
  provider_model_not_found: "未找到上游模型",
};
export function reason(a: API.GatewayEgress | undefined) {
  if (!a) return "暂无尝试记录";
  if (a.delivery_failed) return "交付失败";
  if (a.failure_code && Object.hasOwn(failures, a.failure_code))
    return failures[a.failure_code];
  return label(a.proof_kind ?? a.state);
}
export function money(micros?: number) {
  if (micros == null || !Number.isSafeInteger(micros)) return "—";
  return (
    "¥" +
    (micros / 1e6).toLocaleString("zh-CN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    })
  );
}
export function elapsed(start?: string, end?: string) {
  return start && end ? duration(Date.parse(end) - Date.parse(start)) : "—";
}
export function caller(r: API.GatewayTrafficRow) {
  return (
    r.consumer_name ?? originNames[r.origin ?? ""] ?? r.origin ?? "未记录来源"
  );
}
function finalState(r: API.GatewayTrafficRow) {
  if (r.attempts?.some((a) => a.delivery_failed)) return "交付失败";
  return label(r.state);
}
export function attemptLabel(row: API.GatewayTrafficRow) {
  const attempts = row.attempts ?? [];
  const channels = new Set(attempts.map((a) => a.channel_id).filter(Boolean));
  const credentials = new Set(
    attempts.map((a) => a.credential_id).filter(Boolean),
  );
  if (channels.size > 1) return "跨线路切换";
  if (credentials.size > 1) return "切换账号";
  return credentials.size === 1 && attempts.every((a) => a.credential_id)
    ? "同账号重试"
    : "多次尝试";
}

function trailTitle(r: API.GatewayTrafficRow) {
  const attempts = r.attempts ?? [];
  const last = attempts.at(-1);
  if (!last) return finalState(r) + " · 无出站记录";
  return [
    finalState(r),
    attempts.length > 1 ? attemptLabel(r) : null,
    last.channel_name ?? "未知线路",
  ]
    .filter(Boolean)
    .join(" · ");
}

function useEvidence(
  r: API.GatewayTrafficRow,
  actorID: string,
  enabled: boolean,
) {
  const evidence = useSWR(
    enabled && r.id && r.source !== "legacy"
      ? ["gateway-evidence", actorID, getSessionGeneration(), r.id]
      : null,
    () => inspectGateway({ request_id: r.id }),
    { revalidateOnFocus: false, refreshInterval: active(r) ? 4000 : 0 },
  );
  const observations = evidence.data?.dispatches?.find(
    (d) => d.freezeId === r.id,
  )?.attempts;
  return { evidence, observations };
}
export function RequestTrail({
  actorID,
  item: r,
  live,
  open,
  children,
}: {
  item: API.GatewayTrafficRow;
  actorID: string;
  live: boolean;
  open: () => void;
  children?: React.ReactNode;
}) {
  const { observations } = useEvidence(
    r,
    actorID,
    Boolean(r.stream && r.attempts?.some((a) => a.id && a.ttft_ms == null)),
  );
  const last = r.attempts?.at(-1);
  return (
    <section
      aria-label="当前请求路径"
      className="@container space-y-4 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Typeset
          as="h2"
          variant="label"
          className="mr-auto flex items-center gap-2"
        >
          {live && <span className="size-2 rounded-full bg-chart-2" />}
          {live ? "实时路由" : "请求路径"}
          {(r.attempts?.length ?? 0) > 1 && (
            <Typeset as="span" variant="caption">
              {attemptLabel(r)} · {r.attempts?.length} 次尝试
            </Typeset>
          )}
        </Typeset>
        <Button
          size="sm"
          variant="ghost"
          onClick={open}
          aria-label={"展开路由 " + short(r.id)}
        >
          {stamp(r.updated_at, true)} · {short(r.id)} 展开 <ChevronRight />
        </Button>
      </div>
      <ol className="grid min-w-0 items-center gap-5 py-2 @3xl:grid-cols-[1fr_1.6fr_2fr_1.3fr] @3xl:gap-8">
        {[
          {
            name: "调用方",
            icon: caller(r) === "Agent" ? Box : UserRound,
            title: caller(r),
            desc: [
              r.actor_id ? "主体 " + short(r.actor_id) : "未记录主体",
              r.project_id && "项目 " + short(r.project_id),
            ]
              .filter(Boolean)
              .join(" · "),
          },
          {
            name: "AI 网关",
            icon: Route,
            title:
              [r.routing_group, r.model_code].filter(Boolean).join(" → ") ||
              "未记录逻辑模型",
            desc: r.strategy
              ? strategy(r.strategy)
              : (r.protocol ?? "未记录选择规则"),
          },
          {
            name: "上游线路",
            icon: Server,
            title: r.attempts?.length
              ? r.attempts.map((a, index) => {
                  const first =
                    a.ttft_ms ??
                    (a.id
                      ? observations?.find((o) => o.id === a.id)?.firstContentMs
                      : undefined);
                  return (
                    <Typeset
                      as="span"
                      key={a.id ?? index}
                      className="block py-1 not-first:mt-1 not-first:border-t not-first:pt-2"
                    >
                      {a.attempt_no ?? index + 1} ·{" "}
                      {a.channel_name ?? "未知线路"}
                      {a.credential_id && " · 账号 " + short(a.credential_id)}
                      <Typeset
                        as="span"
                        className={
                          "block text-xs font-normal " +
                          (a.failure_code || a.delivery_failed
                            ? "text-destructive"
                            : "text-muted-foreground")
                        }
                      >
                        {[
                          reason(a),
                          a.target_model && "发送 " + a.target_model,
                          first != null && "首内容 " + duration(first),
                          a.started_at &&
                            a.finished_at &&
                            "耗时 " + elapsed(a.started_at, a.finished_at),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Typeset>
                    </Typeset>
                  );
                })
              : "无出站记录",
            desc: null,
          },
          {
            name: "结果",
            icon:
              r.state === "settled" &&
              !r.attempts?.some((a) => a.delivery_failed)
                ? CheckCircle2
                : Network,
            title: finalState(r),
            desc: last?.response_model
              ? "服务声明 " + last.response_model
              : last
                ? "未披露应答型号"
                : "—",
          },
        ].map(({ name, icon: Icon, title, desc }, i) => (
          <li key={name} className="relative min-w-0">
            {i > 0 && (
              <span
                aria-hidden
                className="absolute bottom-full left-1/2 h-5 w-px bg-border @3xl:top-1/2 @3xl:right-full @3xl:left-auto @3xl:h-px @3xl:w-8"
              >
                <span className="absolute bottom-0 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-muted-foreground @3xl:top-1/2 @3xl:right-0 @3xl:left-auto @3xl:translate-x-0 @3xl:-translate-y-1/2" />
              </span>
            )}
            <div
              className={
                "flex items-center gap-3 rounded-xl border bg-background p-3 @3xl:flex-col @3xl:gap-2 @3xl:text-center " +
                (i === 1 ? "border-foreground/60 ring-4 ring-muted" : "")
              }
            >
              <Icon
                aria-hidden
                className={
                  i === 1 || Icon === CheckCircle2
                    ? "size-6 shrink-0 text-chart-2"
                    : "size-6 shrink-0 text-muted-foreground"
                }
              />
              <div className="min-w-0 space-y-1">
                <Typeset variant="caption" className={i === 1 ? "" : "sr-only"}>
                  {name}
                </Typeset>
                <Typeset as="div" variant="label" className="wrap-anywhere">
                  {title}
                </Typeset>
                {desc && (
                  <Typeset variant="caption" className="wrap-anywhere">
                    {desc}
                  </Typeset>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {children}
    </section>
  );
}

function RecordedDecision({
  evidence,
  item,
}: {
  evidence: SWRResponse<API.GatewayInspection>;
  item: API.GatewayTrafficRow;
}) {
  const { data, error, isLoading, mutate } = evidence;
  if (isLoading) return <Spinner aria-label="读取选择依据" />;
  if (error)
    return (
      <Retry
        title="执行记录暂不可用，仍可核对业务账本"
        action={() => void mutate()}
      />
    );
  const names = new Map(
    (item.attempts ?? [])
      .filter((a) => a.member_release_id)
      .map((a) => [
        a.member_release_id ?? "",
        (a.channel_name ?? "渠道") + " / 凭据 " + short(a.credential_id),
      ]),
  );
  const decisions = data?.dispatches?.flatMap((d) => d.decisions ?? []) ?? [];
  return (
    <div className="space-y-3">
      {decisions.length ? (
        decisions.map((decision, i) => (
          <section key={i}>
            <Typeset variant="muted">
              第 {decision.attemptNo ?? i + 1} 次选择 ·{" "}
              {stamp(decision.observedAt, true)} · 实例{" "}
              {short(decision.instance)}
            </Typeset>
            <Decision data={decision} names={names} />
          </section>
        ))
      ) : (
        <Typeset variant="muted">
          未找到该单的选择快照，无法还原候选排序。
        </Typeset>
      )}
      {data?.recent?.length ? (
        <section>
          <Typeset as="h4" variant="label">
            关联入口事件
          </Typeset>
          <ul className="divide-y text-sm">
            {data.recent.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap justify-between gap-2 py-2"
              >
                <span className="wrap-anywhere">
                  {originNames[r.callerService ?? ""] ?? "未知来源"} ·{" "}
                  {r.operation}
                </span>
                <span>
                  {stamp(r.createdAt)} · {r.httpStatus ?? label(r.outcome)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
function Attempt({
  data: a,
  sample,
}: {
  data: API.GatewayEgress;
  sample?: API.GatewayObservedAttempt;
}) {
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Typeset as="h4" className="font-medium wrap-anywhere">
          {a.attempt_no} · {a.channel_name ?? "未记录渠道"}
        </Typeset>
        <Status value={a.proof_kind ?? a.state} />
      </div>
      <ValueList
        items={[
          [
            "线路",
            <Identifier key="channel" value={a.channel_id} name="渠道 ID" />,
          ],
          ["凭据标识", short(a.credential_id)],

          ["协议", a.protocol],
          ["发送型号", a.target_model],
          ["服务声明", a.response_model ?? "未披露"],
          ["开始", stamp(a.started_at, true)],
          ["首内容", duration(a.ttft_ms ?? sample?.firstContentMs)],
          ["尝试耗时", elapsed(a.started_at, a.finished_at)],
          ["结果", reason(a)],
          [
            "输入 / 输出",
            count(a.input_tokens) + " / " + count(a.output_tokens),
          ],
          ["其中缓存读取", count(a.cached_tokens)],
          [
            "采购成本",
            money(a.purchase_micros) + (a.purchase_estimated ? "（估算）" : ""),
          ],
        ]}
      />
      {a.proof_kind ? (
        <Typeset variant="caption">
          {a.proof_kind === "rejected"
            ? "对方明确拒绝且未计费。"
            : "已确认未发送。"}
          {a.failure_code ? "原因码 " + a.failure_code : ""}
        </Typeset>
      ) : null}
    </li>
  );
}

function active(r: API.GatewayTrafficRow) {
  return ["sending", "pending", "received"].includes(r.state ?? "");
}
export function RequestDetails({
  item,
  actorID,
  close,
}: {
  item: API.GatewayTrafficRow;
  actorID: string;
  close: () => void;
}) {
  const { data, error } = useSWR(
    item.id
      ? ["gateway-request", actorID, getSessionGeneration(), item.id]
      : null,
    () => listGatewayTraffic({ request_id: item.id, limit: 1 }),
    { refreshInterval: (d) => (active(d?.items?.[0] ?? item) ? 4000 : 0) },
  );
  const r = data?.items?.[0] ?? item;
  const { evidence, observations } = useEvidence(r, actorID, true);
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>请求详情</SheetTitle>
          <SheetDescription className="wrap-anywhere">
            {trailTitle(r)}
          </SheetDescription>
        </SheetHeader>
        <div className="min-w-0 space-y-5 px-4 pb-6">
          {error || (data && !data.items?.length) ? (
            <Typeset role="alert" className="text-destructive">
              订单未能更新，显示选中时的记录。
            </Typeset>
          ) : null}
          <ValueList
            items={[
              [
                "请求",
                <Identifier key="request" value={r.id} name="请求 ID" />,
              ],
              ["发起时间", stamp(r.created_at, true)],
              ["来源", caller(r)],
              ["授权", r.grant_id],
              ["主体", r.actor_id],
              ["空间", r.scope_id],
              ["项目", r.project_id],
              ["运行", r.run_id],
              ["路由组", r.routing_group],
              ["请求模型", r.model_code],

              [
                "接口",
                [r.protocol, r.stream ? "流式" : "非流式"]
                  .filter(Boolean)
                  .join(" · "),
              ],
              ["策略", r.strategy ? strategy(r.strategy) : "—"],
            ]}
          />
          <section className="space-y-3 border-t pt-4">
            <Typeset as="h3" className="font-medium">
              选择依据
            </Typeset>
            {r.id && r.source !== "legacy" ? (
              <RecordedDecision evidence={evidence} item={r} />
            ) : (
              <Typeset variant="muted">历史记录未保存选择快照。</Typeset>
            )}
          </section>
          <section className="border-t pt-4">
            <Typeset as="h3" className="font-medium">
              实际尝试 · {r.attempts?.length ?? 0}
            </Typeset>
            {r.attempts?.length ? (
              <ol className="divide-y">
                {r.attempts.map((a) => (
                  <Attempt
                    key={a.id}
                    data={a}
                    sample={
                      a.id
                        ? observations?.find((o) => o.id === a.id)
                        : undefined
                    }
                  />
                ))}
              </ol>
            ) : (
              <Typeset variant="muted" className="my-2">
                尚无上游尝试记录。
              </Typeset>
            )}
            <Typeset variant="caption">
              首内容从本次上游流式调用开始计算，忽略响应头与空帧。型号来自请求记录和上游声明，中转内部转发路径无法独立验证。
            </Typeset>
          </section>
          <section className="space-y-3 border-t pt-4">
            <Typeset as="h3" className="font-medium">
              交付与账务
            </Typeset>
            <ValueList
              items={[
                ["业务状态", <Status key="status" value={r.state} />],
                [
                  "预占状态",
                  r.hold_closed == null
                    ? "—"
                    : r.hold_closed
                      ? "已关闭"
                      : "持有中",
                ],
                ["预占积分", count(r.reserved_credits)],
                ["扣除积分", count(r.charged_credits)],
                ["释放积分", count(r.released_credits)],
                ["销售金额", money(r.sale_micros)],
                ["更新时间", stamp(r.updated_at, true)],
              ]}
            />
            {r.state === "unknown" ? (
              <Typeset variant="body" className="text-destructive">
                结果待核对。请按原单和实际回执对账，避免重复发送或推定退款。
              </Typeset>
            ) : null}
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
