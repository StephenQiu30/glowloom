"use client";

import { PageActionToolbar } from "@/components/layout/page-toolbar";
import Link from "next/link";
import {
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  Check,
  ClipboardCheck,
  Pencil,
  Route,
  Save,
  X,
} from "lucide-react";
import { ModelTitle } from "./model-title";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { providerLabel } from "@/components/providers/provider-label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Toolbar } from "@/components/ui/toolbar";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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

import {
  modelPreset,
  setCredentialState,
  type AiServiceConfiguration,
  type CredentialState,
  type GatewayModel,
  type GatewayRoute,
  type OnboardingSummary,
} from "@/lib/ai-service-admin";
import { AiServiceAction } from "./admin-action";
import {
  priceSummary,
  SetupSelectField,
  uuidPattern,
  type RunMutation,
} from "./admin-fields";
import { AiServiceTable } from "./admin-table";
import { ModelPrice, PriceDialog } from "./model-sale";
import { onboardingState } from "./onboarding-verification";

type PurchaseRoute = {
  id: string;
  model: GatewayModel;
  route: GatewayRoute;
  label: string;
};

const generatedGroup = new RegExp(`(?:^|/)${uuidPattern}$`);
const emptySupplierID = "00000000-0000-0000-0000-000000000000";

function hasAccount({ supplier_id }: OnboardingSummary) {
  return Boolean(supplier_id && supplier_id !== emptySupplierID);
}

function needsAttention({ state }: OnboardingSummary) {
  return (
    state === "prepared" ||
    state === "verifying" ||
    state === "failed" ||
    state === "stale"
  );
}

const overviewViews = [
  ["suppliers", "供应商"],
  ["records", "接入记录"],
] as const;
const accountViews = [
  ["routes", "模型路由"],
  ["records", "接入记录"],
  ["bindings", "待处理型号"],
  ["credentials", "账号凭据"],
] as const;

function ChannelNavigation({
  views,
  current,
  provider,
  account,
}: {
  views: readonly (readonly [string, string])[];
  current: string;
  provider?: string;
  account?: string;
}) {
  return (
    <nav aria-label="渠道视图" className="flex gap-1 overflow-x-auto">
      {views.map(([key, label]) => {
        const params = new URLSearchParams();
        if (provider) params.set("provider", provider);
        if (key !== views[0][0]) params.set("view", key);
        const href =
          "/admin/providers" +
          (params.size ? `?${params}` : "") +
          (account ? `#channel-${account}` : "");
        return (
          <Button
            key={key}
            asChild
            variant={current === key ? "secondary" : "ghost"}
            size="sm"
          >
            <Link
              href={href}
              scroll={false}
              aria-current={current === key ? "page" : undefined}
            >
              {label}
            </Link>
          </Button>
        );
      })}
    </nav>
  );
}

function subscribeAccount(listener: () => void) {
  window.addEventListener("hashchange", listener);
  window.addEventListener("popstate", listener);
  return () => {
    window.removeEventListener("hashchange", listener);
    window.removeEventListener("popstate", listener);
  };
}

export function ChannelCatalog({
  configuration,
  toolbarActions,
  provider,
  view,
  openCandidate,
  startRoute,
  onDelete,
  busy,
  run,
}: {
  configuration: AiServiceConfiguration;
  toolbarActions: ReactNode;
  provider?: string;
  view?: string;
  openCandidate: (id: string) => void;
  startRoute: (id: string) => void;
  onDelete: (ids: string[]) => Promise<void>;
  busy: boolean;
  run: RunMutation;
}) {
  const accountHash = useSyncExternalStore(
    subscribeAccount,
    () => window.location.hash,
    () => "",
  );
  const catalogID = useId();
  const catalogFocus = useRef<HTMLElement>(null);
  const [editing, setEditing] = useState<{
    provider: string;
    selectRoute: boolean;
    routeID?: string;
    triggerID: string;
  } | null>(null);
  const { onboarding, models, credentials } = configuration;
  const routes = configuration.routes.filter(
    ({ pending_onboarding }) => !pending_onboarding,
  );
  const providerOf = (key?: string) => key || "custom";
  const nameOf = (key: string) =>
    configuration.model_presets?.find(({ adapter }) => adapter === key)
      ?.provider ?? providerLabel(key);
  const managed = configuration.supplier_accounts ?? [];
  const accountRecords = onboarding.filter(hasAccount);
  const pendingRecords = onboarding.filter(needsAttention);
  const modelIDsWithRoutes = new Set(routes.map(({ route }) => route.model_id));
  const providers = [
    ...new Set([
      ...managed.map((account) => account.provider),
      ...routes.map(({ provider_key }) => providerOf(provider_key)),
      ...accountRecords.map(({ provider_key }) => providerOf(provider_key)),
    ]),
  ].sort((a, b) => nameOf(a).localeCompare(nameOf(b), "zh-CN"));
  const hasRecord = new Set(onboarding.map(({ model_id }) => model_id));
  const drafts = models.filter(
    ({ draft, enabled, model }) =>
      (draft || enabled) &&
      !hasRecord.has(model.id) &&
      !modelIDsWithRoutes.has(model.id),
  );
  const modelsByID = new Map(models.map(({ model }) => [model.id, model]));
  const purchaseRoutes = new Map<string, PurchaseRoute[]>();
  const accountsByID = new Map(managed.map((account) => [account.id, account]));
  for (const { route, provider_key } of routes) {
    const model = modelsByID.get(route.model_id);
    if (!model || !route.id) continue;
    const providerKey = providerOf(provider_key);
    const choices = purchaseRoutes.get(providerKey) ?? [];
    const account = accountsByID.get(route.supplier);
    const modelName =
      model.name && model.name !== route.upstream_model
        ? model.name
        : (modelPreset(
            configuration.model_presets,
            model,
            providerKey,
            route.upstream_model,
          )?.name ?? route.upstream_model);
    const accountName =
      account?.name || (generatedGroup.test(route.group) ? "" : route.group);
    choices.push({
      id: route.id,
      model,
      route,
      label: accountName ? `${modelName} · ${accountName}` : modelName,
    });
    purchaseRoutes.set(providerKey, choices);
  }

  function editPriceButton(key: string, route?: GatewayRoute) {
    const routeID = route?.id;
    const options = purchaseRoutes.get(key) ?? [];
    const targetID =
      routeID ?? (options.length === 1 ? options[0].id : undefined);
    const triggerID = `${catalogID}-price-${encodeURIComponent(routeID ?? key)}`;
    return (
      <AiServiceAction
        key="price"
        id={triggerID}
        label="编辑采购价"
        icon={Pencil}
        aria-haspopup="dialog"
        disabled={
          busy || (route ? !modelsByID.has(route.model_id) : !options.length)
        }
        onClick={() =>
          setEditing({
            provider: key,
            routeID: targetID,
            selectRoute: !route && options.length > 1,
            triggerID,
          })
        }
      />
    );
  }

  const choices = (editing && purchaseRoutes.get(editing.provider)) ?? [];
  const selected = choices.find((item) => item.id === editing?.routeID);
  const choiceLabels = new Set<string>();
  const repeatedLabels = new Set<string>();
  if (editing?.selectRoute) {
    for (const { label } of choices) {
      if (choiceLabels.has(label)) repeatedLabels.add(label);
      choiceLabels.add(label);
    }
  }
  function choiceLabel(item: PurchaseRoute) {
    if (!repeatedLabels.has(item.label)) return item.label;
    const shortID = item.id.slice(0, 8);
    const needsFullID = choices.some(
      (other) =>
        other !== item &&
        other.label === item.label &&
        other.id.startsWith(shortID),
    );
    return `${item.label} · ${needsFullID ? item.id : shortID}`;
  }
  const closeEditor = () => setEditing(null);
  const priceDialog = editing && (
    <PriceDialog
      title="编辑采购价"
      description={
        editing.selectRoute
          ? nameOf(editing.provider)
          : (selected?.label ?? "渠道已不可用")
      }
      busy={busy}
      onClose={closeEditor}
      triggerID={editing.triggerID}
      fallbackFocus={catalogFocus}
    >
      {editing.selectRoute && (
        <SetupSelectField
          label="渠道型号"
          placeholder="选择渠道型号"
          value={selected?.id ?? ""}
          disabled={busy}
          onValueChange={(id) => setEditing({ ...editing, routeID: id })}
          options={choices.map((item) => [item.id, choiceLabel(item)])}
        />
      )}
      {selected && (
        <ModelPrice
          key={JSON.stringify([selected.id, selected.route.purchase_version])}
          model={selected.model}
          route={selected.route}
          busy={busy}
          run={run}
          onPublished={closeEditor}
        />
      )}
    </PriceDialog>
  );
  const records = (
    candidates: OnboardingSummary[],
    rawDrafts: typeof drafts = [],
  ) => (
    <ChannelRecords
      candidates={candidates}
      drafts={rawDrafts}
      modelsByID={modelsByID}
      providerName={(key) => nameOf(providerOf(key))}
      openCandidate={openCandidate}
      startRoute={startRoute}
      onDelete={onDelete}
    />
  );

  if (!provider || !providers.includes(provider)) {
    const current = view === "records" ? "records" : "suppliers";
    return (
      <section
        ref={catalogFocus}
        tabIndex={-1}
        className="flex min-w-0 flex-col gap-6"
      >
        <Toolbar className="flex-wrap gap-2">
          <ChannelNavigation views={overviewViews} current={current} />
          <PageActionToolbar label="渠道操作">
            {toolbarActions}
          </PageActionToolbar>
        </Toolbar>
        {current === "records" ? (
          records(onboarding, drafts)
        ) : (
          <AiServiceTable
            label="供应商"
            columns={["供应商", "渠道账号", "待处理", "操作"]}
            empty="暂无供应商"
            rows={providers.map((key) => ({
              id: key,
              label: nameOf(key),
              cells: [
                <Button
                  key="provider"
                  asChild
                  variant="link"
                  className="w-fit max-w-full px-0"
                >
                  <Link
                    href={`/admin/providers?provider=${encodeURIComponent(key)}`}
                  >
                    <ProviderLogo adapterKey={key} iconOnly />
                    {nameOf(key)}
                  </Link>
                </Button>,
                new Set([
                  ...managed.filter((a) => a.provider === key).map((a) => a.id),
                  ...routes
                    .filter(
                      ({ provider_key }) => providerOf(provider_key) === key,
                    )
                    .map(({ route }) => route.supplier),
                  ...accountRecords
                    .filter(
                      ({ provider_key }) => providerOf(provider_key) === key,
                    )
                    .map(({ supplier_id }) => supplier_id),
                ]).size,
                pendingRecords.filter(
                  (record) =>
                    hasAccount(record) &&
                    providerOf(record.provider_key) === key,
                ).length +
                  managed
                    .filter((a) => a.provider === key)
                    .reduce(
                      (n, a) =>
                        n +
                        a.bindings.filter(
                          (b) => b.state !== "active" && b.state !== "inactive",
                        ).length,
                      0,
                    ),
                editPriceButton(key),
              ],
            }))}
          />
        )}
        {priceDialog}
      </section>
    );
  }

  const supplierRoutes = routes.filter(
    ({ provider_key }) => providerOf(provider_key) === provider,
  );
  const supplierRecords = accountRecords.filter(
    ({ provider_key }) => providerOf(provider_key) === provider,
  );
  const accounts = [
    ...new Set([
      ...managed.filter((a) => a.provider === provider).map((a) => a.id),
      ...supplierRoutes.map(({ route }) => route.supplier),
      ...supplierRecords.flatMap(({ supplier_id }) =>
        supplier_id ? [supplier_id] : [],
      ),
    ]),
  ];
  const requestedAccount = accountHash.startsWith("#channel-")
    ? accountHash.slice("#channel-".length)
    : "";
  const account = accounts.includes(requestedAccount)
    ? requestedAccount
    : (supplierRoutes[0]?.route.supplier ?? accounts[0]);
  const managedAccount = accountsByID.get(account);
  const current = accountViews.find(([key]) => key === view)?.[0] ?? "routes";
  const accountName = (id: string) =>
    accountsByID.get(id)?.name ?? `供应商账号 · ${id.slice(0, 8)}`;
  return (
    <section
      ref={catalogFocus}
      tabIndex={-1}
      aria-label={nameOf(provider)}
      className="flex min-w-0 flex-col gap-6"
    >
      <Toolbar className="flex-wrap gap-3">
        <AiServiceAction
          label="返回供应商"
          icon={ArrowLeft}
          href="/admin/providers"
        />
        <ItemTitle role="heading" aria-level={2}>
          {nameOf(provider)}
        </ItemTitle>
        <PageActionToolbar label="渠道操作">{toolbarActions}</PageActionToolbar>
      </Toolbar>
      <Toolbar className="flex-wrap gap-2">
        <ChannelNavigation
          views={accountViews}
          current={current}
          provider={provider}
          account={account}
        />
        {accounts.length > 1 && (
          <PageActionToolbar label="渠道筛选">
            <Select
              value={account}
              onValueChange={(id) => {
                window.location.hash = `channel-${id}`;
              }}
            >
              <SelectTrigger aria-label="选择渠道账号">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {accounts.map((id) => (
                    <SelectItem value={id} key={id}>
                      {accountName(id)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PageActionToolbar>
        )}
      </Toolbar>
      <section
        key={`${account}:${current}`}
        id={`channel-${account}`}
        aria-label={`账号 ${accountName(account)}`}
      >
        {current === "routes" && (
          <RoutesList
            configuration={configuration}
            routes={supplierRoutes.filter(
              ({ route }) => route.supplier === account,
            )}
            editPrice={(route) => editPriceButton(provider, route)}
            onDelete={onDelete}
          />
        )}
        {current === "records" &&
          records(
            supplierRecords.filter(
              ({ supplier_id }) => supplier_id === account,
            ),
          )}
        {current === "credentials" && (
          <CredentialList
            credentials={credentials.filter(
              ({ supplier_id }) => supplier_id === account,
            )}
            busy={busy}
            run={run}
          />
        )}
        {current === "bindings" && (
          <AiServiceTable
            label="待处理型号"
            columns={["型号", "状态"]}
            empty="暂无待处理型号"
            rows={(managedAccount?.bindings ?? [])
              .filter(
                (binding) =>
                  binding.state !== "active" && binding.state !== "inactive",
              )
              .map((binding) => {
                const label =
                  configuration.model_presets?.find(
                    (p) => p.key === binding.key,
                  )?.name ?? binding.key;
                const status =
                  binding.state === "price_changed"
                    ? "待核对价格"
                    : binding.state === "configuration_required"
                      ? "待补充规格或采购价"
                      : "待验证型号授权";
                return {
                  id: binding.key,
                  label,
                  status,
                  cells: [label, status],
                };
              })}
          />
        )}
      </section>
      {priceDialog}
    </section>
  );
}

function ChannelRecords({
  candidates,
  drafts,
  modelsByID,
  providerName,
  onDelete,
  openCandidate,
  startRoute,
}: {
  candidates: OnboardingSummary[];
  drafts: AiServiceConfiguration["models"];
  modelsByID: Map<string, GatewayModel>;
  providerName: (key?: string) => string;
  onDelete: (ids: string[]) => Promise<void>;
  openCandidate: (id: string) => void;
  startRoute: (id: string) => void;
}) {
  return (
    <AiServiceTable
      label="接入记录"
      columns={["模型", "状态", "操作"]}
      empty="暂无接入记录"
      onDelete={onDelete}
      rows={[
        ...candidates.map((candidate) => ({
          id: candidate.id,
          deleteID:
            candidate.state === "prepared" || candidate.state === "failed"
              ? candidate.id
              : undefined,
          label: candidate.upstream_model,
          terms: [
            modelsByID.get(candidate.model_id)?.name ?? "",
            providerName(candidate.provider_key),
          ],
          status: onboardingState[candidate.state],
          cells: [
            <ModelTitle
              key="model"
              name={
                modelsByID.get(candidate.model_id)?.name ||
                candidate.upstream_model
              }
              adapter={candidate.provider_key}
              title={candidate.upstream_model}
            />,
            onboardingState[candidate.state],
            <AiServiceAction
              key="open"
              label={candidate.state === "prepared" ? "继续接入" : "查看回执"}
              icon={ClipboardCheck}
              onClick={() => openCandidate(candidate.id)}
            />,
          ],
        })),
        ...drafts.map(({ model }) => ({
          id: model.id,
          label: model.name,
          status: "待接入",
          cells: [
            model.name,
            "待接入",
            <AiServiceAction
              key="continue"
              label="继续接入"
              icon={Route}
              onClick={() => startRoute(model.id)}
            />,
          ],
        })),
      ]}
    />
  );
}

function RoutesList({
  editPrice,
  configuration,
  routes,
  onDelete,
}: {
  configuration: AiServiceConfiguration;
  routes: AiServiceConfiguration["routes"];
  editPrice: (route: GatewayRoute) => ReactNode;
  onDelete: (ids: string[]) => Promise<void>;
}) {
  const activeCredentials = new Set(
    configuration.credentials
      .filter(({ state }) => state === "active")
      .map(({ id }) => id),
  );
  return (
    <AiServiceTable
      label="供应商路由"
      onDelete={onDelete}
      columns={["模型", "采购价", "状态", "操作"]}
      empty="暂无渠道"
      rows={routes.map(({ route, enabled, provider_key }) => {
        const status = !enabled
          ? "未启用"
          : activeCredentials.has(route.credential)
            ? "可用"
            : "凭据不可用";
        const model = configuration.models.find(
          ({ model }) => model.id === route.model_id,
        )?.model;
        const preset =
          model &&
          modelPreset(
            configuration.model_presets,
            model,
            provider_key,
            route.upstream_model,
          );
        const modelName = preset?.name || model?.name || route.upstream_model;
        return {
          id:
            route.id ??
            JSON.stringify([
              route.model_id,
              route.supplier,
              route.credential,
              route.group,
              route.upstream_model,
              route.base_url,
              route.priority,
            ]),
          deleteID: route.id,
          label: route.upstream_model,
          terms: [modelName, model?.name ?? ""],
          status,
          cells: [
            <ModelTitle
              key="model"
              name={modelName}
              adapter={preset?.adapter ?? provider_key}
              title={route.upstream_model}
            />,
            priceSummary(route.purchase, route.protocol),
            <Badge
              key="status"
              variant={status === "可用" ? "secondary" : "outline"}
            >
              {status}
            </Badge>,
            route.id && editPrice(route),
          ],
        };
      })}
    />
  );
}

const credentialOptions = [
  ["active", "可用"],
  ["draining", "排空"],
  ["revoked", "撤销（不可恢复）"],
] as const;

function CredentialList({
  credentials,
  run,
  busy,
}: {
  credentials: AiServiceConfiguration["credentials"];
  run: RunMutation;
  busy: boolean;
}) {
  const [states, setStates] = useState<Record<string, CredentialState>>({});
  const [revoke, setRevoke] = useState<string>();

  function save(id: string) {
    const state = states[id];
    if (!state) return;
    void run(() => setCredentialState(id, state), "凭据状态已更新。").then(
      (saved) => {
        if (!saved) return;
        setStates((current) =>
          Object.fromEntries(
            Object.entries(current).filter(([key]) => key !== id),
          ),
        );
        setRevoke(undefined);
      },
    );
  }
  return (
    <>
      <AiServiceTable
        label="供应商凭据"
        columns={["凭据", "状态", "操作"]}
        empty="暂无供应商凭据"
        rows={credentials.map((credential) => ({
          id: credential.id,
          label: credential.id,
          terms: [credential.supplier_id],
          status: credentialOptions.find(
            ([key]) => key === credential.state,
          )?.[1],
          cells: [
            <ItemContent key="credential">
              <ItemTitle className="wrap-anywhere">{credential.id}</ItemTitle>
              <ItemDescription className="line-clamp-none wrap-anywhere">
                供应商 {credential.supplier_id}
              </ItemDescription>
            </ItemContent>,
            <Select
              key="state"
              value={states[credential.id] ?? credential.state}
              disabled={busy || credential.state === "revoked"}
              onValueChange={(value) =>
                setStates((current) => ({
                  ...current,
                  [credential.id]: value as CredentialState,
                }))
              }
            >
              <SelectTrigger aria-label={`凭据 ${credential.id} 状态`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {credentialOptions.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>,
            <AiServiceAction
              key="save"
              disabled={
                busy ||
                !states[credential.id] ||
                states[credential.id] === credential.state ||
                credential.state === "revoked"
              }
              onClick={() =>
                states[credential.id] === "revoked"
                  ? setRevoke(credential.id)
                  : save(credential.id)
              }
              label="保存状态"
              icon={Save}
            />,
          ],
        }))}
      />
      <AlertDialog
        open={Boolean(revoke)}
        onOpenChange={(open) => {
          if (!open) setRevoke(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>撤销这个凭据？</AlertDialogTitle>
            <AlertDialogDescription>
              凭据撤销后无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel aria-label="取消" title="取消" size="icon">
              <X aria-hidden="true" />
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                if (revoke) save(revoke);
              }}
              aria-label="确认撤销"
              title="确认撤销"
              size="icon"
            >
              <Check aria-hidden="true" />
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
