"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import { ModelPrice } from "./model-sale";
import { AdminHeading } from "@/components/governance/admin-layout";
import { HeaderLinks } from "@/components/layout/header-navigation";
import { toast } from "@/components/feedback/notification";
import { getSessionGeneration, RequestError } from "@/lib/request";
import useSWR from "swr";
import { AiServiceAction } from "./admin-action";
import { ArkVideoEstimate } from "./ark-video-estimate";
import { GatewayRequests } from "./request-log";
import { ChannelCatalog } from "./channel-catalog";
import { ModelCatalog } from "./model-catalog";
import { SupplierCatalog } from "./supplier-catalog";

import { deleteAiRoutes } from "@/api/aiGateway";

import {
  ModelOnboardingDialog,
  type ModelOnboarding,
} from "./model-onboarding";
import { TooltipProvider } from "@/components/ui/tooltip";

import { useCallback, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  Layers,
  Plus,
  RefreshCw,
  ClipboardCheck,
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
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

import {
  loadAiServiceConfiguration,
  type AiServiceConfiguration,
} from "@/lib/ai-service-admin";
import type { RunMutation } from "./admin-fields";
import { protocolLabels } from "./admin-forms";
import { OnboardingPanel, onboardingState } from "./onboarding-verification";
import { modeLabel } from "./media-fields";

import { mutationMessage } from "./mutation-message";
import { CreditManagement } from "./credit-management";
type Entry = "models" | "providers" | "suppliers" | "requests" | "billing";
const serviceLinks = [
  ["models", "/admin/models", "模型"],
  ["providers", "/admin/providers", "供应商"],
  ["requests", "/admin/models/requests", "请求记录"],
] as const;

export function AiServiceAdmin({
  entry = "models",
  entityID,
  initialProvider,
  channelView,
}: {
  entry?: Entry;
  entityID?: string;
  initialProvider?: string;
  channelView?: string;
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
  if (entry === "billing")
    return (
      <CreditManagement key={session.session_id} actorID={session.actor.id} />
    );
  return (
    <>
      <HeaderLinks
        label="AI 网关"
        active={entry === "suppliers" ? "providers" : entry}
        links={serviceLinks.map(([id, href, label]) => ({
          id,
          href,
          label,
        }))}
      />
      {entry === "requests" ? (
        <GatewayRequests actorID={session.actor.id} />
      ) : (
        <AiServiceConfigurationPage
          key={`${session.actor.id}:${entry}:${entityID ?? ""}:${initialProvider ?? ""}:${channelView ?? ""}`}
          actorID={session.actor.id}
          entry={entry}
          entityID={entityID}
          initialProvider={initialProvider}
          channelView={channelView}
        />
      )}{" "}
    </>
  );
}

function AiServiceConfigurationPage({
  actorID,
  entry,
  entityID,
  initialProvider,
  channelView,
}: {
  actorID: string;
  entry: Exclude<Entry, "billing" | "requests">;
  entityID?: string;
  initialProvider?: string;
  channelView?: string;
}) {
  const { selected: space } = useSpace();
  const defaultScope = space?.writable ? space.id : undefined;
  const {
    data: cachedConfiguration,
    error: readError,
    isLoading,
    isValidating,
    mutate: mutateConfiguration,
  } = useSWR(
    ["ai-service-admin-configuration", actorID, getSessionGeneration()],
    () => loadAiServiceConfiguration(),
    {
      dedupingInterval: 30_000,
      revalidateOnFocus: false,
      shouldRetryOnError: false,
    },
  );
  const accessDenied =
    readError instanceof RequestError && [401, 403].includes(readError.status);
  const configuration = accessDenied ? undefined : cachedConfiguration;
  const [setup, setSetup] = useState<ModelOnboarding>();
  const [discard, setDiscard] = useState<() => void>();
  const [candidate, setCandidate] = useState<string>();
  const [inDetail, setInDetail] = useState(
    entry === "providers" && Boolean(entityID),
  );
  const [error, setError] = useState("");
  const feedbackID = useId();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const dirty = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  const setupTrigger = useRef<HTMLElement>(null);
  const refresh = useCallback(() => {
    void mutateConfiguration();
  }, [mutateConfiguration]);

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
      const message = mutationMessage(cause);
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

  function go() {
    dirty.current = false;
    setCandidate(undefined);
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

  function requestNavigation() {
    requestChange(go);
  }

  function openSetup(next: ModelOnboarding) {
    const trigger = document.activeElement;
    setupTrigger.current =
      trigger instanceof HTMLElement && trigger !== document.body
        ? trigger
        : null;
    go();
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

  const showListing = !inDetail && !candidate;
  const toolbarActions = showListing && (
    <>
      <AiServiceAction
        label="刷新配置"
        icon={RefreshCw}
        disabled={busy || isValidating}
        onClick={refresh}
      />
      {entry === "models" && (
        <ArkVideoEstimate presets={configuration?.model_presets} />
      )}
      {(entry === "models" || entry === "providers") && (
        <AiServiceAction
          icon={Plus}
          variant="default"
          label="新增接入"
          disabled={busy || !configuration}
          onClick={startModel}
        />
      )}
    </>
  );

  const content = (
    <>
      <div
        ref={heading}
        tabIndex={-1}
        aria-label="AI 网关"
        role="group"
        className="sr-only"
      />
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
              onClick={refresh}
            >
              重试
            </Button>
          }
        />
      )}
      {!configuration && isLoading && !readError && (
        <ContentState
          state="loading"
          title="正在读取 AI 服务…"
          loadingLayout="table"
        />
      )}
      {configuration && (
        <div className="min-w-0">
          {inDetail && entityID ? (
            <ProviderDetail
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
              back={() => go()}
              retryRoute={startRoute}
            />
          ) : entry === "models" ? (
            <ModelCatalog
              initialModelID={entityID}
              busy={busy}
              run={run}
              toolbarActions={toolbarActions}
              configuration={configuration}
            />
          ) : entry === "providers" ? (
            <ChannelCatalog
              toolbarActions={toolbarActions}
              configuration={configuration}
              provider={initialProvider}
              view={channelView}
              openCandidate={openCandidate}
              startRoute={startRoute}
              onDelete={deleteChannels}
              busy={busy}
              run={run}
            />
          ) : (
            <SupplierCatalog
              configuration={configuration}
              scope={defaultScope}
              toolbarActions={toolbarActions}
              onOnboard={(preset) =>
                openSetup({ providerID: preset.adapter, presetKey: preset.key })
              }
            />
          )}
        </div>
      )}
    </>
  );

  return (
    <TooltipProvider>
      <div className="admin-page">
        {inDetail ? (
          <AdminHeading title="供应商路由详情" />
        ) : (
          <h1 className="sr-only">AI 网关</h1>
        )}
        <div className="admin-page">{content}</div>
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
            onClose={() => requestNavigation()}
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

function ProviderDetail({
  id,
  configuration,
  openCandidate,
  run,
  busy,
}: {
  id: string;
  configuration: AiServiceConfiguration;
  openCandidate: (id: string) => void;
  run: RunMutation;
  busy: boolean;
}) {
  const routeRow = configuration.routes.find(({ route }) => route.id === id);
  const route = routeRow?.route;
  const candidate = configuration.onboarding.find((item) => item.id === id);
  const linkedModel = configuration.models.find(
    (row) => row.model.id === route?.model_id,
  )?.model;
  return (
    <div className="flex flex-col gap-4">
      <AiServiceAction
        label="返回列表"
        icon={ArrowLeft}
        href={
          routeRow
            ? `/admin/providers?provider=${encodeURIComponent(routeRow.provider_key || "custom")}#channel-${routeRow.route.supplier}`
            : "/admin/providers"
        }
      />
      {route ? (
        <Card>
          <CardHeader>
            <CardTitle className="wrap-anywhere">
              {route.upstream_model}
            </CardTitle>
            <CardDescription>
              {protocolLabels[linkedModel?.protocol ?? route.protocol] ??
                "供应商路由"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Badge variant="secondary" className="w-fit">
              {routeRow.enabled ? "已启用" : "未启用"}
            </Badge>
            {linkedModel?.modes?.length ? (
              <Detail
                label="支持模式"
                value={linkedModel.modes.map(modeLabel).join("、")}
              />
            ) : null}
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
      ) : candidate ? (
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
