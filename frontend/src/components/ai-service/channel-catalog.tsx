"use client";

import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Check,
  ClipboardCheck,
  Eye,
  Route,
  Save,
  X,
} from "lucide-react";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { providerLabel } from "@/components/providers/provider-label";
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
  setCredentialState,
  type AiServiceConfiguration,
  type CredentialState,
  type OnboardingSummary,
} from "@/lib/ai-service-admin";
import { AiServiceAction } from "./admin-action";
import { FormDetails, priceSummary, type RunMutation } from "./admin-fields";
import { AiServiceTable } from "./admin-table";
import { onboardingState } from "./onboarding-verification";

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

function RouteModel({ name, upstream }: { name?: string; upstream: string }) {
  return (
    <ItemContent>
      <ItemTitle className="wrap-anywhere">{name || upstream}</ItemTitle>
      {name && name !== upstream && (
        <ItemDescription className="line-clamp-none wrap-anywhere">
          {upstream}
        </ItemDescription>
      )}
    </ItemContent>
  );
}

export function ChannelCatalog({
  configuration,
  toolbarActions,
  provider,
  openCandidate,
  startRoute,
  onDelete,
  busy,
  run,
}: {
  configuration: AiServiceConfiguration;
  toolbarActions: ReactNode;
  provider?: string;
  openCandidate: (id: string) => void;
  startRoute: (id: string) => void;
  onDelete: (ids: string[]) => Promise<void>;
  busy: boolean;
  run: RunMutation;
}) {
  const { onboarding, models, quotas, credentials } = configuration;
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
  const modelNames = new Map(models.map(({ model }) => [model.id, model.name]));
  const records = (
    candidates: AiServiceConfiguration["onboarding"],
    rawDrafts: typeof drafts = [],
  ) => (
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
            modelNames.get(candidate.model_id) ?? "",
            nameOf(providerOf(candidate.provider_key)),
            candidate.group ?? "",
          ],
          status: onboardingState[candidate.state],
          cells: [
            <RouteModel
              key="model"
              name={modelNames.get(candidate.model_id)}
              upstream={candidate.upstream_model}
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
        ...rawDrafts.map(({ model }) => ({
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

  if (!provider || !providers.includes(provider)) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        <AiServiceTable
          label="供应商"
          columns={["供应商", "渠道账号", "待处理", "操作"]}
          empty="暂无供应商"
          toolbarActions={toolbarActions}
          rows={providers.map((key) => ({
            id: key,
            label: nameOf(key),
            cells: [
              <ItemTitle key="provider">
                <ProviderLogo adapterKey={key} iconOnly />
                {nameOf(key)}
              </ItemTitle>,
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
                  hasAccount(record) && providerOf(record.provider_key) === key,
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
              <AiServiceAction
                key="open"
                label={`查看 ${nameOf(key)}`}
                icon={Eye}
                href={`/admin/providers?provider=${encodeURIComponent(key)}`}
              />,
            ],
          }))}
        />
        {(pendingRecords.length > 0 || drafts.length > 0) &&
          records(pendingRecords, drafts)}
      </div>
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
  return (
    <section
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
        <Toolbar className="ml-auto">{toolbarActions}</Toolbar>
      </Toolbar>
      {accounts.map((account) => {
        const managedAccount = managed.find((a) => a.id === account);
        const pendingBindings =
          managedAccount?.bindings.filter(
            (b) => b.state !== "active" && b.state !== "inactive",
          ) ?? [];
        const accountRoutes = supplierRoutes.filter(
          ({ route }) => route.supplier === account,
        );
        const recordsForAccount = supplierRecords.filter(
          ({ supplier_id }) => supplier_id === account,
        );
        const groups = new Set([
          managedAccount?.quota_group,
          ...accountRoutes.map(({ route }) => route.group),
          ...recordsForAccount.map(({ group }) => group),
        ]);
        const accountQuotas = quotas.filter(({ name }) => groups.has(name));
        const accountCredentials = credentials.filter(
          ({ supplier_id }) => supplier_id === account,
        );
        const accountName =
          managedAccount?.name ??
          accountRoutes[0]?.route.group ??
          recordsForAccount[0]?.group ??
          account.slice(0, 8);
        const pending = recordsForAccount.filter(needsAttention);
        const history = recordsForAccount.filter(
          (record) => !needsAttention(record),
        );
        return (
          <section
            key={account}
            id={`channel-${account}`}
            aria-label={`账号 ${accountName}`}
            className="flex min-w-0 flex-col gap-3"
          >
            {(managedAccount || accounts.length > 1) && (
              <ItemTitle role="heading" aria-level={3}>
                {accountName}
              </ItemTitle>
            )}
            {accountRoutes.length > 0 && (
              <RoutesList
                configuration={configuration}
                routes={accountRoutes}
                onDelete={onDelete}
              />
            )}
            {pending.length > 0 && records(pending)}
            {pendingBindings.length > 0 && (
              <AiServiceTable
                label="待处理型号"
                columns={["型号", "状态"]}
                empty="暂无待处理型号"
                rows={pendingBindings.map((binding) => {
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
            <FormDetails label="账号设置" keepMounted={false}>
              {accountCredentials.length > 0 && (
                <CredentialList
                  credentials={accountCredentials}
                  busy={busy}
                  run={run}
                />
              )}
              {accountQuotas.length > 0 && (
                <AiServiceTable
                  label="共享配额"
                  columns={["配额组", "并发", "请求／分钟"]}
                  empty="暂无共享配额"
                  rows={accountQuotas.map((quota) => ({
                    id: quota.name,
                    label: quota.name,
                    cells: [quota.name, quota.concurrency, quota.rpm],
                  }))}
                />
              )}
            </FormDetails>
            {history.length > 0 && (
              <FormDetails label="验证记录" keepMounted={false}>
                {records(history)}
              </FormDetails>
            )}
          </section>
        );
      })}
    </section>
  );
}

function RoutesList({
  configuration,
  routes,
  onDelete,
}: {
  configuration: AiServiceConfiguration;
  routes: AiServiceConfiguration["routes"];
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
      columns={["模型 / 上游型号", "配额组", "采购价", "状态", "操作"]}
      empty="暂无渠道"
      rows={routes.map(({ route, enabled }) => {
        const status = !enabled
          ? "未启用"
          : activeCredentials.has(route.credential)
            ? "可用"
            : "凭据不可用";
        const modelName = configuration.models.find(
          ({ model }) => model.id === route.model_id,
        )?.model.name;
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
          terms: [modelName ?? "", route.group],
          status,
          cells: [
            <RouteModel
              key="model"
              name={modelName}
              upstream={route.upstream_model}
            />,
            route.group,
            priceSummary(route.purchase, route.protocol),
            <Badge
              key="status"
              variant={status === "可用" ? "secondary" : "outline"}
            >
              {status}
            </Badge>,
            route.id && (
              <AiServiceAction
                label="查看路由"
                icon={Eye}
                href={`/admin/providers/${route.id}`}
              />
            ),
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
