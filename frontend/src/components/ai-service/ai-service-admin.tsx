"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import Link from "next/link";
import { ModelPrice } from "./model-sale";
import { AdminHeading } from "@/components/governance/admin-layout";
import { toast } from "@/components/feedback/notification";
import { RequestError } from "@/lib/request";
import { AiServiceAction } from "./admin-action";
import { ArkVideoEstimate } from "./ark-video-estimate";
import { ChannelCatalog } from "./channel-catalog";
import { ModelCatalog } from "./model-catalog";
import { SupplierCatalog } from "./supplier-catalog";
import { CreditGrants } from "./credit-grants";
import { deleteAiRoutes } from "@/api/aiGateway";
import { AiServiceTable } from "./admin-table";
import {
  ModelOnboardingDialog,
  type ModelOnboarding,
} from "./model-onboarding";
import { TooltipProvider } from "@/components/ui/tooltip";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Layers,
  Plus,
  RefreshCw,
  ClipboardCheck,
  Coins,
} from "lucide-react";
import { useOptionalSession } from "@/components/auth/session";
import { ContentState } from "@/components/layout/content-state";
import { useSpace } from "@/components/spaces/space-context";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ItemContent, ItemDescription } from "@/components/ui/item";

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import {
  loadAiServiceConfiguration,
  type AiServiceConfiguration,
} from "@/lib/ai-service-admin";
import type { RunMutation } from "./admin-fields";
import { CreditsForm, ReconciliationForm, protocolLabels } from "./admin-forms";
import { OnboardingPanel, onboardingState } from "./onboarding-verification";
import { modeLabel } from "./media-fields";

const operationErrors = new Map([
  ["invalid_request_error", "请检查配置"],
  ["ai_invalid", "请核对模型协议、输入输出上限、计量规格和渠道配置。"],
  ["permission_error", "当前账号无权执行此操作"],
  ["idempotency_conflict", "数据已更新，请刷新后重试"],
  ["insufficient_credits", "验证空间积分不足"],
  [
    "model_grant_pending",
    "账号鉴权通过，尚缺此型号的授权证据。可在单型号配置中确认生成试跑。",
  ],
  ["provider_key_rejected", "供应商未接受 API Key，请核对后重试"],
  ["provider_key_scope", "API Key 缺少只读接口权限"],
  ["provider_key_check_unsupported", "该地址不支持只读鉴权，可选择生成试跑"],
  ["trial_confirmation_required", "请先确认试跑费用"],
  ["budget_exceeded", "超出预算上限，请核对后重试"],
  ["model_unavailable", "接入服务暂时不可用"],
  ["ai_result_unknown", "提交结果待确认，请核对原记录"],
  ["request_unconfirmed", "提交结果待确认，请核对原记录"],
]);

const billingTabs = [
  ["credit-grants", "赠送单"],
  ["credits", "对账"],
] as const;
type Entry = "models" | "providers" | "suppliers" | "billing";
type BillingTab = (typeof billingTabs)[number][0];
const serviceLinks = [
  ["models", "/admin/models", "已接入模型"],
  ["providers", "/admin/providers", "接入渠道"],
  ["suppliers", "/admin/models/suppliers", "供应商与服务"],
] as const;

export function AiServiceAdmin({
  entry = "models",
  entityID,
  initialProvider,
}: {
  entry?: Entry;
  entityID?: string;
  initialProvider?: string;
}) {
  const session = useOptionalSession();
  if (!session || !isPlatformAdmin(session.actor.platform_role))
    return (
      <ContentState
        state="error"
        title="暂无访问权限"
        description="此页面仅向平台管理员开放。"
      />
    );
  return (
    <AiServiceConfigurationPage
      key={`${session.actor.id}:${entry}:${entityID ?? ""}:${initialProvider ?? ""}`}
      actorID={session.actor.id}
      entry={entry}
      entityID={entityID}
      initialProvider={initialProvider}
    />
  );
}

function AiServiceConfigurationPage({
  actorID,
  entry,
  entityID,
  initialProvider,
}: {
  actorID: string;
  entry: Entry;
  entityID?: string;
  initialProvider?: string;
}) {
  const { selected: space } = useSpace();
  const defaultScope = space?.writable ? space.id : undefined;
  const [configuration, setConfiguration] =
    useState<AiServiceConfiguration | null>(null);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<BillingTab>("credit-grants");
  const [billingAction, setBillingAction] = useState<"fund" | "reconcile">();
  const [setup, setSetup] = useState<ModelOnboarding>();
  const [discard, setDiscard] = useState<() => void>();
  const [candidate, setCandidate] = useState<string>();
  const [inDetail, setInDetail] = useState(Boolean(entityID));
  const [readError, setReadError] = useState(false);
  const [error, setError] = useState("");
  const feedbackID = useId();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const submitting = useRef(false);
  const dirty = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  const setupTrigger = useRef<HTMLElement>(null);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    loadAiServiceConfiguration(controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setConfiguration(next);
        setReadError(false);
        setLoading(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setReadError(true);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [revision]);

  const run: RunMutation = async (action, success, reload = true) => {
    if (submitting.current) return false;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      if (success) toast.success(success, { id: feedbackID });
      else toast.dismiss(feedbackID);
      if (reload) refresh();
      return true;
    } catch (cause) {
      const fallback = "保存失败，请重试";
      const message =
        cause instanceof RequestError
          ? (operationErrors.get(cause.code) ?? fallback)
          : cause instanceof Error &&
              cause.name === "Error" &&
              !cause.message.startsWith("Request failed")
            ? cause.message || fallback
            : fallback;
      setError(message);
      toast.error(message, { id: feedbackID });
      return false;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  async function deleteChannels(ids: string[]) {
    await deleteAiRoutes({ ids });
    refresh();
  }

  const [selectedAttempt, setSelectedAttempt] = useState("");

  function go(next: BillingTab = tab) {
    dirty.current = false;
    setTab(next);
    setCandidate(undefined);
    setBillingAction(undefined);
    setSetup(undefined);
    setInDetail(false);
    setError("");
  }

  function requestChange(action: () => void) {
    if (busy) return;
    if (dirty.current) {
      setDiscard(() => () => {
        dirty.current = false;
        setError("");
        action();
      });
      return;
    }
    setError("");
    action();
  }

  function requestNavigation(next: BillingTab = tab) {
    requestChange(() => go(next));
  }

  function openSetup(next: ModelOnboarding) {
    const trigger = document.activeElement;
    setupTrigger.current =
      trigger instanceof HTMLElement && trigger !== document.body
        ? trigger
        : null;
    go(tab);
    setSetup(next);
  }

  function startModel() {
    openSetup({ providerID: initialProvider });
  }

  function startRoute(id?: string) {
    openSetup({ existing: true, modelID: id });
  }

  function openCandidate(id: string) {
    go();
    setCandidate(id);
    requestAnimationFrame(() => heading.current?.focus());
  }

  function openBilling(action: "fund" | "reconcile", attempt = "") {
    go(action === "fund" ? "credit-grants" : "credits");
    setSelectedAttempt(attempt);
    setBillingAction(action);
    requestAnimationFrame(() => heading.current?.focus());
  }
  const title = entry === "billing" ? "平台账务" : "AI 服务";
  const showListing = !inDetail && !billingAction && !candidate;

  function reload() {
    setReadError(false);
    setLoading(true);
    refresh();
  }

  const toolbarActions = showListing && (
    <>
      <AiServiceAction
        label="刷新配置"
        icon={RefreshCw}
        disabled={busy || loading}
        onClick={reload}
      />
      {entry === "models" && (
        <ArkVideoEstimate presets={configuration?.model_presets} />
      )}
      {(entry === "models" || entry === "providers") && (
        <AiServiceAction
          icon={Plus}
          variant="default"
          label="新增接入"
          disabled={busy}
          onClick={startModel}
        />
      )}
      {entry === "billing" && tab === "credit-grants" && (
        <AiServiceAction
          icon={Coins}
          label="赠送积分"
          disabled={busy}
          onClick={() => openBilling("fund")}
        />
      )}
      {entry === "billing" && tab === "credits" && (
        <AiServiceAction
          icon={ClipboardCheck}
          label="手动对账"
          disabled={busy}
          onClick={() => openBilling("reconcile")}
        />
      )}
    </>
  );

  const wrapContent = (body: ReactNode) =>
    entry === "billing" ? (
      <TabsContent value={tab} className="min-w-0">
        {body}
      </TabsContent>
    ) : (
      <div className="min-w-0">{body}</div>
    );
  const content = (
    <>
      <div
        ref={heading}
        tabIndex={-1}
        aria-label={title}
        role="group"
        className="admin-toolbar"
      >
        {entry === "billing" ? (
          <TabsList variant="line" aria-label="账务管理">
            {billingTabs.map(([value, label]) => (
              <TabsTrigger key={value} value={value} disabled={!configuration}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        ) : (
          <nav aria-label="AI 服务管理" className="flex flex-wrap gap-1">
            {serviceLinks.map(([key, href, label]) => (
              <Button
                key={key}
                variant={key === entry ? "secondary" : "ghost"}
                size="sm"
                asChild
              >
                <Link
                  href={href}
                  aria-current={key === entry ? "page" : undefined}
                >
                  {label}
                </Link>
              </Button>
            ))}
          </nav>
        )}
      </div>
      {readError && configuration && (
        <FeedbackToast message="AI 服务刷新失败" />
      )}
      {readError && !configuration && (
        <ContentState
          state="error"
          title="暂时无法读取 AI 服务"
          actions={
            <Button
              variant="outline"
              size="sm"
              data-size="feedback"
              onClick={reload}
            >
              重试
            </Button>
          }
        />
      )}
      {!configuration && loading && (
        <ContentState
          state="loading"
          title="正在读取 AI 服务…"
          loadingLayout="table"
        />
      )}
      {configuration &&
        wrapContent(
          inDetail && entityID ? (
            <EntityDetail
              entry={entry}
              id={entityID}
              configuration={configuration}
              openCandidate={openCandidate}
              run={run}
              busy={busy}
            />
          ) : candidate ? (
            <OnboardingPanel
              key={candidate}
              id={candidate}
              models={configuration.models}
              run={run}
              busy={busy}
              refreshConfiguration={refresh}
              back={() => go(tab)}
              retryRoute={startRoute}
            />
          ) : entry === "models" ? (
            <ModelCatalog
              toolbarActions={toolbarActions}
              configuration={configuration}
            />
          ) : entry === "providers" ? (
            <ChannelCatalog
              toolbarActions={toolbarActions}
              configuration={configuration}
              provider={initialProvider}
              openCandidate={openCandidate}
              startRoute={startRoute}
              onDelete={deleteChannels}
              busy={busy}
              run={run}
            />
          ) : entry === "suppliers" ? (
            <SupplierCatalog
              configuration={configuration}
              scope={defaultScope}
              toolbarActions={toolbarActions}
              onOnboard={(preset) =>
                openSetup({ providerID: preset.adapter, presetKey: preset.key })
              }
            />
          ) : billingAction === "fund" || billingAction === "reconcile" ? (
            <Card>
              <CardHeader>
                <CardTitle>
                  {billingAction === "fund"
                    ? "提交积分赠送单"
                    : "供应商账单对账"}
                </CardTitle>
                <CardAction>
                  <AiServiceAction
                    label="返回列表"
                    icon={ArrowLeft}
                    disabled={busy}
                    onClick={() => requestNavigation(tab)}
                  />
                </CardAction>
              </CardHeader>
              <CardContent>
                {billingAction === "fund" ? (
                  <CreditsForm
                    run={run}
                    busy={busy}
                    defaultScope={defaultScope}
                  />
                ) : (
                  <ReconciliationForm
                    run={run}
                    busy={busy}
                    unknown={configuration.unknown}
                    initialAttempt={selectedAttempt}
                  />
                )}
              </CardContent>
            </Card>
          ) : tab === "credit-grants" ? (
            <CreditGrants
              actorID={actorID}
              orders={configuration.credit_grants ?? []}
              busy={busy}
              run={run}
              toolbarActions={toolbarActions}
            />
          ) : (
            <AiServiceTable
              toolbarActions={toolbarActions}
              label="待对账请求"
              columns={["原请求", "原尝试", "状态", "操作"]}
              empty="暂无待对账请求"
              rows={configuration.unknown.map((row) => ({
                id: row.attempt_id,
                label: row.request_id,
                terms: [row.attempt_id],
                cells: [
                  row.request_id,
                  row.attempt_id,
                  "待核对",
                  <AiServiceAction
                    key="reconcile"
                    label="核对账单"
                    icon={ClipboardCheck}
                    onClick={() => openBilling("reconcile", row.attempt_id)}
                  />,
                ],
              }))}
            />
          ),
        )}
    </>
  );

  return (
    <TooltipProvider>
      <div
        className="admin-page"
        onChangeCapture={() => {
          if (billingAction) dirty.current = true;
        }}
      >
        {inDetail ? (
          <AdminHeading
            title={entry === "providers" ? "供应商路由详情" : "模型详情"}
            detail
          />
        ) : (
          <h1 className="sr-only">{title}</h1>
        )}
        {entry === "billing" ? (
          <Tabs
            value={tab}
            onValueChange={(value) => requestNavigation(value as BillingTab)}
            className="admin-page"
          >
            {content}
          </Tabs>
        ) : (
          <div className="admin-page">{content}</div>
        )}
        {configuration && setup && (
          <ModelOnboardingDialog
            setup={setup}
            configuration={configuration}
            scope={defaultScope}
            busy={busy}
            error={error}
            run={run}
            refresh={refresh}
            allowExistingModel={
              (entry === "models" || entry === "providers") &&
              configuration.models.some(
                ({ enabled, draft }) => enabled || draft,
              )
            }
            onDirty={(value) => {
              dirty.current = value;
            }}
            onChangeRequest={requestChange}
            onClose={() => requestNavigation(tab)}
            restoreFocus={() => {
              const trigger = setupTrigger.current;
              (trigger?.isConnected ? trigger : heading.current)?.focus();
            }}
          />
        )}
        <AlertDialog
          open={discard !== undefined}
          onOpenChange={(open) => {
            if (!open) setDiscard(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>离开当前表单？</AlertDialogTitle>
              <AlertDialogDescription>
                尚未保存的内容需要重新填写。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>继续填写</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  discard?.();
                }}
              >
                离开表单
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </TooltipProvider>
  );
}

function EntityDetail({
  entry,
  id,
  configuration,
  openCandidate,
  run,
  busy,
}: {
  entry: Entry;
  id: string;
  configuration: AiServiceConfiguration;
  openCandidate: (id: string) => void;
  run: RunMutation;
  busy: boolean;
}) {
  const modelRow =
    entry === "models"
      ? configuration.models.find(({ model }) => model.id === id)
      : undefined;
  const routeRow =
    entry === "providers"
      ? configuration.routes.find(({ route }) => route.id === id)
      : undefined;
  const candidate = configuration.onboarding.find((item) => item.id === id);
  const model = modelRow?.model;
  const route = routeRow?.route;
  const preset = model?.preset_key
    ? configuration.model_presets?.find(({ key }) => key === model.preset_key)
    : undefined;
  const modelAvailable =
    modelRow?.enabled &&
    !modelRow.draft &&
    configuration.routes.some(
      ({ route, enabled, pending_onboarding }) =>
        enabled &&
        !pending_onboarding &&
        route.model_id === modelRow.model.id &&
        configuration.credentials.some(
          ({ id, state }) => id === route.credential && state === "active",
        ),
    );
  const linkedModel =
    model ??
    configuration.models.find((row) => row.model.id === route?.model_id)?.model;
  return (
    <div className="flex flex-col gap-4">
      <AiServiceAction
        label="返回列表"
        icon={ArrowLeft}
        href={
          entry === "models"
            ? "/admin/models"
            : routeRow
              ? `/admin/providers?provider=${encodeURIComponent(routeRow.provider_key || "custom")}#channel-${routeRow.route.supplier}`
              : "/admin/providers"
        }
      />
      {model || route ? (
        <Card>
          <CardHeader>
            <CardTitle className="wrap-anywhere">
              {model?.name ?? route?.upstream_model}
            </CardTitle>
            <CardDescription>
              {protocolLabels[linkedModel?.protocol ?? route?.protocol ?? ""] ??
                "供应商路由"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Badge variant="secondary" className="w-fit">
              {model
                ? modelAvailable
                  ? "可用"
                  : "不可用"
                : routeRow?.enabled
                  ? "已启用"
                  : "未启用"}
            </Badge>
            {linkedModel?.modes?.length ? (
              <Detail
                label="支持模式"
                value={linkedModel.modes.map(modeLabel).join("、")}
              />
            ) : null}
            {model && modelAvailable && (
              <ModelPrice
                key={JSON.stringify([model.id, model.sale_version])}
                model={model}
                supplierSnapshot={
                  model.video_metering
                    ? preset?.price_snapshots?.[model.video_metering.resolution]
                    : (preset?.price_snapshot ?? undefined)
                }
                run={run}
                busy={busy}
              />
            )}
            {route && (
              <>
                <Detail label="供应商地址" value={route.base_url} />
                {linkedModel && route.id && (
                  <ModelPrice
                    key={JSON.stringify([route.id, route.purchase_version])}
                    model={linkedModel}
                    route={route}
                    run={run}
                    busy={busy}
                  />
                )}
                <Detail label="共享配额组" value={route.group} />
              </>
            )}
            <div className="flex flex-wrap gap-2">
              {candidate && (
                <AiServiceAction
                  onClick={() => openCandidate(candidate.id)}
                  label="查看验证"
                  icon={ClipboardCheck}
                />
              )}
            </div>
          </CardContent>
        </Card>
      ) : candidate && entry === "providers" ? (
        <Card>
          <CardHeader>
            <CardTitle>{candidate.upstream_model}</CardTitle>
            <CardDescription>
              {onboardingState[candidate.state]}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AiServiceAction
              label="查看验证"
              icon={ClipboardCheck}
              onClick={() => openCandidate(candidate.id)}
            />
          </CardContent>
        </Card>
      ) : (
        <ContentState
          icon={Layers}
          title="未找到此版本"
          description="返回列表查看可用模型或供应商路由。"
        />
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <ItemContent className="wrap-anywhere">
      <ItemDescription>{label}</ItemDescription>
      {value}
    </ItemContent>
  );
}
