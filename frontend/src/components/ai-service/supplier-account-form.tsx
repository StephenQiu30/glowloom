"use client";

import { useRef, useState } from "react";
import {
  onboardAiSupplierAccount,
  rotateAiSupplierAccount,
} from "@/api/aiGateway";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Toolbar } from "@/components/ui/toolbar";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
} from "@/components/ui/item";
import type { AiServiceConfiguration } from "@/lib/ai-service-admin";
import {
  CheckField,
  FormDetails,
  priceSummary,
  SetupSelectField,
  type RunMutation,
} from "./admin-fields";
import type { SetupProvider } from "./onboarding-catalog";

const bindingLabels: Record<string, string> = {
  active: "可用",
  inactive: "不可用",
  permission_pending: "待验证 · 缺少型号授权",
  configuration_required: "待补充规格或采购价",
  price_changed: "价格已更新，请重新核对",
};

export function SupplierAccountForm({
  provider,
  configuration,
  busy,
  run,
  onDirty,
  onIndividual,
}: {
  provider: SetupProvider;
  configuration: AiServiceConfiguration;
  busy: boolean;
  run: RunMutation;
  onDirty: (value: boolean) => void;
  onIndividual: () => void;
}) {
  const accounts =
    configuration.supplier_accounts?.filter(
      (a) => a.provider === provider.id,
    ) ?? [];
  const [choice, setChoice] = useState(
    accounts.find((a) => a.state === "active")?.id ?? "new",
  );
  const [name, setName] = useState(provider.name);
  const [group, setGroup] = useState("");
  const [keys, setKeys] = useState<string[]>([]);
  const [results, setResults] = useState<API.AccountBinding[]>([]);
  const newID = useRef<string | undefined>(undefined);
  const replacement = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const account = accounts.find((a) => a.id === choice);
  const presets =
    configuration.model_presets?.filter((p) => p.adapter === provider.id) ?? [];
  const bindings = new Map(
    [...(account?.bindings ?? []), ...results].map((row) => [row.key, row]),
  );
  const selected = presets.filter((p) => keys.includes(p.key));
  function switchAccount(value: string) {
    newID.current = undefined;
    if (secret.current) secret.current.value = "";
    if (replacement.current) replacement.current.value = "";
    setChoice(value);
    setKeys([]);
    setResults([]);
    setGroup("");
    onDirty(false);
  }
  async function submit() {
    newID.current ??= crypto.randomUUID();
    const id = account?.id ?? newID.current;
    const response = await onboardAiSupplierAccount({
      id,
      provider: provider.id,
      name: account?.name ?? name.trim(),
      ...(!account && {
        key: secret.current?.value,
        quota_group: group || undefined,
      }),
      presets: selected.map((p) => ({
        key: p.key,
        snapshot: p.price_snapshot ?? undefined,
      })),
    });
    if (secret.current) secret.current.value = "";
    setResults(response);
    setChoice(id);
    setKeys([]);
    newID.current = undefined;
    onDirty(false);
  }
  return (
    <FieldGroup>
      {accounts.length > 0 && (
        <SetupSelectField
          label="供应商账号"
          value={choice}
          disabled={busy}
          onValueChange={switchAccount}
          options={[
            ...accounts.map((a) => [a.id, a.name] as const),
            ["new", "新增账号"],
          ]}
        />
      )}
      {!account && choice === "new" && (
        <>
          <Field>
            <FieldLabel htmlFor="supplier-account-name">账号名称</FieldLabel>
            <Input
              id="supplier-account-name"
              maxLength={120}
              value={name}
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value);
                onDirty(true);
              }}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="supplier-account-key">API Key</FieldLabel>
            <Input
              id="supplier-account-key"
              type="password"
              ref={secret}
              required
              maxLength={8192}
              autoComplete="new-password"
              disabled={busy}
              onChange={() => onDirty(true)}
            />
          </Field>
          {configuration.quotas.some((q) => !q.name.startsWith("local/")) && (
            <FormDetails label="共享配额">
              <SetupSelectField
                label="配额组"
                value={group || "new"}
                disabled={busy}
                onValueChange={(v) => {
                  setGroup(v === "new" ? "" : v);
                  onDirty(true);
                }}
                options={[
                  ["new", "独立账号配额"],
                  ...configuration.quotas
                    .filter((q) => !q.name.startsWith("local/"))
                    .map((q) => [q.name, q.name] as const),
                ]}
              />
            </FormDetails>
          )}
        </>
      )}
      {account?.state === "active" && (
        <FormDetails label="轮换凭据">
          <Field>
            <FieldLabel htmlFor="account-replacement">新 API Key</FieldLabel>
            <Input
              id="account-replacement"
              type="password"
              autoComplete="new-password"
              ref={replacement}
              maxLength={8192}
              required
              disabled={busy}
              onChange={() => onDirty(true)}
            />
            <FieldDescription>
              新 Key 须覆盖当前可用型号。切换后，在途任务继续使用原凭据。
            </FieldDescription>
          </Field>
          <Button
            variant="outline"
            className="w-fit"
            disabled={busy}
            onClick={() => {
              const key = replacement.current?.value;
              if (!key) {
                replacement.current?.reportValidity();
                return;
              }
              void run(async () => {
                await rotateAiSupplierAccount(
                  { id: account.id },
                  { previous_credential: account.credential_id, key },
                );
                if (replacement.current) replacement.current.value = "";
                onDirty(keys.length > 0);
              }, "账号凭据已轮换");
            }}
          >
            验证并替换
          </Button>
        </FormDetails>
      )}
      <FieldSet>
        <FieldLegend variant="label">接入型号</FieldLegend>
        <ItemGroup>
          {presets.map((p) => {
            const binding = bindings.get(p.key);
            return (
              <Item key={p.key} size="sm">
                <ItemContent>
                  <CheckField
                    label={p.name}
                    checked={keys.includes(p.key)}
                    disabled={
                      busy ||
                      binding?.state === "active" ||
                      account?.state === "revoked" ||
                      account?.state === "draining"
                    }
                    onCheckedChange={(v) => {
                      setKeys((prev) =>
                        v === true
                          ? [...prev, p.key]
                          : prev.filter((k) => k !== p.key),
                      );
                      onDirty(true);
                    }}
                  />
                  {keys.includes(p.key) && (
                    <ItemDescription>
                      {p.default_price
                        ? priceSummary(p.default_price, p.protocols?.[0] ?? "")
                        : p.rates.length
                          ? p.rates.join(" · ")
                          : p.price_snapshot
                            ? "按供应商费率"
                            : "待补充采购价"}
                    </ItemDescription>
                  )}
                </ItemContent>
                {binding?.state && (
                  <ItemActions>
                    <Badge variant="secondary">
                      {bindingLabels[binding.state] ?? "待验证"}
                    </Badge>
                  </ItemActions>
                )}
              </Item>
            );
          })}
        </ItemGroup>
      </FieldSet>
      {selected.length > 0 && (
        <FieldDescription>
          本次仅做免费检查。首次售价采用供应商费率，倍率 1、10 折。
        </FieldDescription>
      )}
      <Toolbar>
        <Button
          type="button"
          disabled={busy || !keys.length || (!account && !name.trim())}
          onClick={() => {
            if (!account && !secret.current?.value) {
              secret.current?.reportValidity();
              return;
            }
            void run(submit, "已保存型号接入结果");
          }}
        >
          接入所选型号
        </Button>

        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onIndividual}
        >
          单型号配置
        </Button>
      </Toolbar>
    </FieldGroup>
  );
}
