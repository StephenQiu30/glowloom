"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import {
  Ban,
  ChevronLeft,
  KeyRound,
  ShieldCheck,
  ListTree,
  Plus,
  RefreshCw,
} from "lucide-react";
import useSWR, { SWRConfig } from "swr";
import {
  listRoutingGroups,
  listGatewayConsumers,
  registerGatewayConsumer,
  revokeGatewayConsumer,
} from "@/api/aiGateway";
import {
  getSessionGeneration,
  getRequestContext,
  subscribeContextChange,
} from "@/lib/request";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ChoiceFilter, QueryBar } from "@/components/governance/query-controls";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useListPage } from "@/components/layout/use-list-page";
import { DataTable } from "@/components/layout/data-table";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { IconAction } from "@/components/ui/icon-action";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/components/ui/field";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { trafficHref, validField } from "./navigation";
import { ApplicationProtection, trafficClass } from "./protection";
import {
  ValueList,
  stamp,
  short,
  Identifier,
  Status,
  count,
  Retry,
  errorMessage,
} from "./presentation";

function IssueCredential({
  services,
  initial,
  close,
  refresh,
}: {
  services: API.GatewayService[];
  initial?: string;
  close: () => void;
  refresh: () => void;
}) {
  const id = useId();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const [issued, setIssued] = useState<API.IssuedConsumer>();
  const [service, setService] = useState(initial ?? "");
  const [uncertain, setUncertain] = useState(false);
  const busy = useRef(false);
  const key = useRef<string>("");
  const model = services.find((s) => s.model_id === service);
  async function issue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current || !model || issued || uncertain) return;
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const project = String(form.get("project") ?? "").trim();
    if (!name || (project && !validField("project_id", project))) {
      setProblem("请填写应用名称，并核对项目 ID。");
      return;
    }
    busy.current = true;
    setSending(true);
    setProblem("");
    try {
      key.current ||= crypto.randomUUID();
      const result = await registerGatewayConsumer({
        name,
        ...(service.startsWith("group/")
          ? { group_code: service }
          : { model_id: service }),
        project_id: project || undefined,
        seconds: Number(form.get("minutes")) * 60,
        budget: Number(form.get("budget")),
        operation_key: key.current,
      });
      if (!result.token || !result.grant_id)
        throw new Error("missing issued token");
      setIssued(result);
      refresh();
    } catch (error) {
      // A lost acknowledgement can leave a live grant. Do not issue a second token on retry.
      const message = errorMessage(error, "未收到签发回执。");
      setProblem(
        message +
          " 请先核对调用方列表，若授权已创建且凭据丢失，请撤销后再签发。",
      );
      setUncertain(true);
      refresh();
    } finally {
      busy.current = false;
      setSending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !sending) close();
      }}
    >
      <DialogContent
        showCloseButton={!sending}
        className="max-h-dvh overflow-y-auto"
        onInteractOutside={(e) => {
          if (issued || sending) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{issued ? "保存调用凭据" : "登记调用方"}</DialogTitle>
          <DialogDescription>
            {issued
              ? "凭据仅显示本次，关闭后无法再次查看。请存入应用的密钥管理服务。"
              : "授权当前空间内的一项对话服务。轮换时先签发新凭据，确认调用方完成切换后再撤销旧凭据。"}
          </DialogDescription>
        </DialogHeader>
        {issued ? (
          <div className="space-y-4">
            <ValueList
              items={[
                [
                  "授权 ID",
                  <Identifier
                    key="grant"
                    value={issued.grant_id}
                    name="授权 ID"
                  />,
                ],
                ["模型", model?.code],
                ["有效期", count((issued.expires_in ?? 0) / 60) + " 分钟"],
                [
                  "凭据",
                  <Identifier
                    key="token"
                    value={issued.token}
                    name="调用凭据"
                  />,
                ],
              ]}
            />
            <Typeset variant="body">
              将应用的 API 地址指向独立网关的 <Typeset as="code">/v1</Typeset>
              ，通过 <Typeset as="code">GET /v1/models</Typeset> 核对授权。
            </Typeset>
            <Typeset
              as="pre"
              className="rounded-md bg-muted p-3 text-xs wrap-anywhere whitespace-pre-wrap"
            >
              {[
                "POST /v1/chat/completions",
                "Authorization: Bearer <应用凭据>",
                "Idempotency-Key: <本次请求的 UUID>",
                "Content-Type: application/json",
                "",
                JSON.stringify(
                  {
                    model: model?.code,
                    messages: [{ role: "user", content: "示例" }],
                    max_completion_tokens: 256,
                  },
                  null,
                  2,
                ),
              ].join("\n")}
            </Typeset>
            <DialogFooter>
              <Button onClick={close}>已保存，关闭</Button>
            </DialogFooter>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={(e) => void issue(e)}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={id + "name"}>应用名称</FieldLabel>
                <Input
                  id={id + "name"}
                  name="name"
                  maxLength={64}
                  required
                  autoComplete="off"
                  placeholder="如工作室助手"
                  disabled={sending || uncertain}
                />
                <FieldDescription>
                  同一空间内名称相同的应用共用限流策略。每份授权单独计算预算。
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={id + "service"}>模型服务</FieldLabel>
                <NativeSelect
                  id={id + "service"}
                  required
                  value={service}
                  onChange={(e) => setService(e.target.value)}
                  disabled={sending || uncertain}
                >
                  <NativeSelectOption value="">选择模型服务</NativeSelectOption>
                  {services.map((s) => (
                    <NativeSelectOption key={s.model_id} value={s.model_id}>
                      {s.name || s.code}
                      {s.name && s.name !== s.code ? " · " + s.code : ""}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldDescription>
                  {service.startsWith("group/")
                    ? "仅允许调用此组。后续新增模型需重新授权。"
                    : "凭据仅可使用所选模型服务，按该服务当前路由分配请求。"}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={id + "project"}>
                  项目 ID（可选）
                </FieldLabel>
                <Input
                  id={id + "project"}
                  name="project"
                  placeholder="UUID"
                  autoComplete="off"
                  maxLength={36}
                  disabled={sending || uncertain}
                />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field>
                  <FieldLabel htmlFor={id + "minutes"}>
                    有效时长（分钟）
                  </FieldLabel>
                  <Input
                    type="number"
                    id={id + "minutes"}
                    name="minutes"
                    required
                    min={1}
                    max={60}
                    defaultValue={15}
                    disabled={sending || uncertain}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={id + "budget"}>预算（积分）</FieldLabel>
                  <Input
                    type="number"
                    id={id + "budget"}
                    name="budget"
                    min={1}
                    max={92233720368547}
                    required
                    disabled={sending || uncertain}
                  />
                </Field>
              </div>
            </FieldGroup>
            {problem ? (
              <Typeset variant="body" role="alert" className="text-destructive">
                {problem}
              </Typeset>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={sending}
                onClick={close}
              >
                {uncertain ? "返回核对" : "取消"}
              </Button>
              <Button type="submit" disabled={!model || sending || uncertain}>
                {sending ? "正在签发" : "签发凭据"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

type ConsumersProps = {
  actorID: string;
  services: API.GatewayService[];
  service?: string;
  loadError: boolean;
  retry: () => void;
};

export function GatewayConsumers(props: ConsumersProps) {
  const context = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  if (!context?.scopeID)
    return <Typeset role="status">请选择创作空间后管理调用方。</Typeset>;
  // Retire the list, open credentials and protection editor together on a space change.
  return (
    <SWRConfig key={context.key} value={{ provider: () => new Map() }}>
      <ScopedConsumers {...props} />
    </SWRConfig>
  );
}

function ScopedConsumers({
  actorID,
  services,
  service,
  loadError,
  retry,
}: ConsumersProps) {
  const { ref, compact } = useCompactTable(900);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [create, setCreate] = useState(false);
  const [selected, setSelected] = useState<API.GatewayConsumer>();
  const [action, setAction] = useState<ConfirmAction | null>(null);
  const grants = useSWR(
    ["gateway-consumers", actorID, service],
    () => listGatewayConsumers({ model_id: service }),
    { refreshInterval: 15000 },
  );
  const groups = useSWR(
    service ? null : ["routing-groups", actorID, getSessionGeneration()],
    () => listRoutingGroups(),
  );
  const available = services.filter(
    (s) =>
      s.enabled &&
      s.primary_member_id &&
      s.capability === "chat" &&
      (!service || s.model_id === service) &&
      (s.eligible_members ?? 0) > 0,
  );
  for (const g of groups.data ?? [])
    if (g.enabled && g.code)
      available.push({
        model_id: g.code,
        code: g.code,
        name: "路由组 · " + g.name,
      });
  const filtered = (grants.data ?? []).filter(
    (c) =>
      (!filter || c.state === filter) &&
      [c.name, c.grant_id, c.model_code, c.application_id].some((v) =>
        v?.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  const { rows, pagination, resetPage } = useListPage(filtered);
  const refresh = () => {
    retry();
    void grants.mutate();
  };
  function revoke(c: API.GatewayConsumer) {
    if (!c.grant_id) return;
    const id = c.grant_id;
    setAction({
      title: "撤销调用凭据？",
      effect:
        "应用「" +
        c.name +
        "」的授权 " +
        short(id) +
        " 将停止接受新请求。已有订单继续按原记录结算。",
      reason: false,
      password: false,
      confirmLabel: "撤销凭据",
      successMessage: "已撤销调用凭据",
      destructive: true,
      run: (_, signal) => revokeGatewayConsumer({ id }, { signal }),
    });
  }
  return (
    <div className="admin-page" ref={ref}>
      <Typeset as="h1" className="sr-only">
        管理调用方
      </Typeset>
      <PageActionToolbar
        label="调用方工具栏"
        filters={
          <QueryBar
            label="筛选调用方"
            search={{
              label: "搜索应用、授权或模型",
              value: search,
              onApply: (v) => {
                setSearch(v);
                resetPage();
              },
            }}
            onReset={
              filter || search
                ? () => {
                    setFilter("");
                    setSearch("");
                    resetPage();
                  }
                : undefined
            }
          >
            <ChoiceFilter
              label="授权状态"
              value={filter}
              options={[
                ["", "全部授权"],
                ["active", "授权中"],
                ["revoked", "已撤销"],
                ["retired", "服务不可用"],
                ["expired", "已过期"],
                ["exhausted", "预算已用尽"],
              ]}
              onChange={(v) => {
                setFilter(v);
                resetPage();
              }}
            />
          </QueryBar>
        }
      >
        <ButtonGroup aria-label="调用方操作">
          <IconAction
            href="/admin/ai-gateway/services"
            label="返回服务"
            icon={ChevronLeft}
            variant="outline"
          />
          <IconAction
            label="刷新调用方"
            icon={RefreshCw}
            variant="outline"
            onClick={refresh}
            disabled={grants.isValidating}
          />
          <IconAction
            label="登记调用方"
            icon={Plus}
            variant="outline"
            onClick={() => setCreate(true)}
            disabled={!available.length || loadError}
          />
        </ButtonGroup>
      </PageActionToolbar>
      {service ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Typeset as="span">
            模型服务 {services.find((s) => s.model_id === service)?.code} ·{" "}
            {short(service)}
          </Typeset>
          <IconAction
            href="/admin/ai-gateway/services?panel=consumers"
            label="查看全部调用方"
            icon={ListTree}
          />
        </div>
      ) : null}
      {loadError ? (
        <Typeset variant="body" role="alert" className="text-destructive">
          服务目录加载失败，暂不能签发新凭据。
        </Typeset>
      ) : !available.length && services.length ? (
        <Typeset variant="muted">
          暂无符合条件的对话服务，请先完成服务配置和成员核验。
        </Typeset>
      ) : null}
      {grants.error ? (
        <Retry title="调用方列表加载失败" action={refresh} />
      ) : (
        <>
          <DataTable
            fixed={compact}
            data={rows}
            label="调用方授权"
            loading={grants.isLoading}
            emptyTitle={
              search || filter ? "没有符合条件的调用方" : "暂未登记调用方"
            }
            getRowId={(c) => c.grant_id ?? ""}
            columnVisibility={{
              model: !compact,
              budget: !compact,
              limits: !compact,
              expiry: !compact,
            }}
            columns={[
              {
                id: "name",
                header: "应用",
                cell: ({ row: { original: c } }) => (
                  <div className="max-w-56 truncate">
                    <Button
                      variant="link"
                      className="h-auto max-w-full p-0"
                      onClick={() => setSelected(c)}
                    >
                      <Typeset as="span" className="truncate">
                        {c.name}
                      </Typeset>
                    </Button>
                    <Typeset variant="caption" className="truncate">
                      {compact ? c.model_code : short(c.grant_id)}
                    </Typeset>
                  </div>
                ),
              },
              {
                id: "model",
                header: "授权模型",
                cell: ({ row: { original: c } }) => c.model_code,
              },
              {
                id: "budget",
                header: "已用 / 预算",
                cell: ({ row: { original: c } }) =>
                  count(c.spent) + " / " + count(c.budget),
              },
              {
                id: "limits",
                header: "应用限额",
                cell: ({ row: { original: c } }) => (
                  <Button
                    variant="link"
                    className="h-auto px-0 text-foreground"
                    onClick={() => setSelected(c)}
                    aria-label={"配置 " + c.name + " 的流量保护"}
                  >
                    <ShieldCheck />
                    {trafficClass(c.traffic_class)} ·{" "}
                    {c.rpm_limit ? count(c.rpm_limit) + " 次/分" : "跟随网关"}
                  </Button>
                ),
              },
              {
                id: "expiry",
                header: "到期时间",
                cell: ({ row: { original: c } }) => stamp(c.expires_at, true),
              },
              {
                id: "status",
                header: "状态",
                meta: { headClassName: compact ? "w-20" : undefined },
                cell: ({ row: { original: c } }) => <Status value={c.state} />,
              },
              {
                id: "actions",
                header: "操作",
                meta: {
                  align: "right",
                  headClassName: compact ? "w-24" : undefined,
                },
                cell: ({ row: { original: c } }) => (
                  <div className="flex justify-end">
                    {!compact ? (
                      <IconAction
                        label={"查看 " + c.name + " 的授权"}
                        icon={KeyRound}
                        onClick={() => setSelected(c)}
                      />
                    ) : null}
                    <IconAction
                      label={"查看 " + c.name + " 的请求"}
                      icon={ListTree}
                      href={trafficHref({ grant_id: c.grant_id })}
                    />
                    <IconAction
                      label={"撤销 " + c.name + " 的授权"}
                      icon={Ban}
                      disabled={c.state === "revoked" || c.state === "expired"}
                      onClick={() => revoke(c)}
                    />
                  </div>
                ),
              },
            ]}
          />
          <ListPagination
            label="调用方分页"
            {...pagination}
            compact={compact}
          />
        </>
      )}
      {create ? (
        <IssueCredential
          services={available}
          initial={service}
          close={() => setCreate(false)}
          refresh={() => void grants.mutate()}
        />
      ) : null}
      {action ? (
        <Confirmation
          action={action}
          onClose={() => setAction(null)}
          onDone={async () => {
            await grants.mutate();
          }}
        />
      ) : null}
      {selected ? (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setSelected(undefined);
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="wrap-anywhere">
                {selected.name}
              </DialogTitle>
              <DialogDescription>
                应用凭据仅在签发时显示。以下标识用于核对来源。
              </DialogDescription>
            </DialogHeader>
            {selected.application_id ? (
              <ApplicationProtection
                application={selected.application_id}
                actor={actorID}
                refresh={() => void grants.mutate()}
              />
            ) : null}
            <ValueList
              items={[
                [
                  "授权",
                  <Identifier
                    key="grant"
                    value={selected.grant_id}
                    name="授权 ID"
                  />,
                ],
                [
                  selected.model_code?.startsWith("group/") ? "路由组" : "模型",
                  selected.model_code,
                ],
                [
                  "服务 ID",
                  selected.model_code?.startsWith("group/")
                    ? undefined
                    : selected.model_id,
                ],
                ["签发人", selected.actor_id],
                ["空间", selected.scope_id],
                ["项目", selected.project_id],
                ["签发", stamp(selected.created_at, true)],
                ["到期", stamp(selected.expires_at, true)],
                ["预算", count(selected.budget)],
                ["已结算", count(selected.spent)],
                ["预占", count(selected.held)],
              ]}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
