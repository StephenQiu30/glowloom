"use client";

import { useRef, useState } from "react";
import {
  discoverAiSupplierAccount,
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
import { DialogFooter } from "@/components/ui/dialog";
import { ProviderLogo } from "@/components/providers/provider-logo";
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
  capabilityLabel,
  CheckField,
  FormDetails,
  priceSummary,
  providerOption,
  SetupSelectField,
  type RunMutation,
} from "./admin-fields";
import type { SetupProvider, SetupModel } from "./onboarding-catalog";

const bindingLabels: Record<string, string> = {
  active: "已启用",
  inactive: "不可用",
  permission_pending: "待验证 · 缺少型号授权",
  configuration_required: "待补充规格或采购价",
  price_changed: "价格已更新，请重新核对",
};

export function SupplierAccountForm({
  provider,
  initialPreset,
  configuration,
  busy,
  run,
  onDirty,
  onReview,
  onCancel,
}: {
  provider: SetupProvider;
  initialPreset?: string;
  configuration: AiServiceConfiguration;
  busy: boolean;
  run: RunMutation;
  onDirty: (value: boolean) => void;
  onReview: (model: SetupModel) => void;
  onCancel: () => void;
}) {
  const accounts =
    configuration.supplier_accounts?.filter(
      (a) => a.provider === provider.id,
    ) ?? [];
  const [choice, setChoice] = useState(
    accounts.find((a) => a.state === "active")?.id ?? "new",
  );
  const [name, setName] = useState(provider.name);
  const [keys, setKeys] = useState<string[]>(() =>
    initialPreset &&
    configuration.model_presets?.some(
      (p) => p.adapter === provider.id && p.key === initialPreset,
    ) &&
    !accounts
      .find((a) => a.id === choice)
      ?.bindings?.some((b) => b.key === initialPreset && b.state === "active")
      ? [initialPreset]
      : [],
  );
  const [results, setResults] = useState<API.AccountBinding[]>([]);
  const [discovery, setDiscovery] = useState<API.DiscoveryResult>();
  const sequence = useRef(0);
  function invalidate() {
    sequence.current++;
    setDiscovery(undefined);
  }
  const newID = useRef<string | undefined>(undefined);
  const replacement = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const account = accounts.find((a) => a.id === choice);
  const presets =
    configuration.model_presets?.filter((p) => p.adapter === provider.id) ?? [];
  const capabilities = [...new Set(presets.map((p) => p.capability))];
  const [category, setCategory] = useState(
    () => presets.find((p) => p.key === initialPreset)?.capability ?? "all",
  );
  const visible = presets.filter(
    (p) => category === "all" || p.capability === category,
  );
  const bindings = new Map(
    [...(account?.bindings ?? []), ...results].map((row) => [row.key, row]),
  );
  const selected = presets.filter((p) => keys.includes(p.key));
  function switchAccount(value: string) {
    invalidate();
    newID.current = undefined;
    if (secret.current) secret.current.value = "";
    if (replacement.current) replacement.current.value = "";
    setChoice(value);
    setCategory("all");
    setKeys(
      initialPreset &&
        presets.some((p) => p.key === initialPreset) &&
        !accounts
          .find((a) => a.id === value)
          ?.bindings?.some(
            (b) => b.key === initialPreset && b.state === "active",
          )
        ? [initialPreset]
        : [],
    );
    setResults([]);
    onDirty(false);
  }
  async function discover() {
    const preset = presets[0];
    if (!preset) return;
    const current = ++sequence.current;
    setDiscovery(undefined);
    newID.current ??= crypto.randomUUID();
    const response = await discoverAiSupplierAccount({
      id: account?.id ?? newID.current,
      provider: provider.id,
      preset: preset.key,
      ...(!account && { key: secret.current?.value.trim() }),
    });
    if (current !== sequence.current) return;
    if (secret.current) secret.current.value = "";
    setDiscovery(response);
  }
  async function submit() {
    if (!discovery) return;
    newID.current ??= crypto.randomUUID();
    const id = account?.id ?? newID.current;
    const response = await onboardAiSupplierAccount({
      id,
      provider: provider.id,
      name: account?.name ?? name.trim(),
      ticket: discovery.ticket,
      presets: selected.map((p) => ({
        key: p.key,
        snapshot: p.price_snapshot ?? undefined,
      })),
    });
    if (secret.current) secret.current.value = "";
    invalidate();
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
            ...accounts.map((a) => providerOption(a.id, a.name, a.provider)),
            providerOption("new", "使用新 API Key", provider.id),
          ]}
        />
      )}
      {!account && choice === "new" && (
        <Field>
          <FieldLabel htmlFor="supplier-account-key">API Key</FieldLabel>
          <Input
            id="supplier-account-key"
            type="password"
            placeholder={
              discovery ? "已验证，重新输入可更换" : "输入供应商 API Key"
            }
            ref={secret}
            required={!discovery}
            maxLength={8192}
            autoComplete="new-password"
            disabled={busy}
            onChange={() => {
              invalidate();
              onDirty(true);
            }}
          />
        </Field>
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
      <Button
        type="button"
        variant="outline"
        disabled={busy || !presets.length || (!account && choice !== "new")}
        onClick={() => {
          if (!account && !secret.current?.value.trim()) {
            if (secret.current) secret.current.value = "";
            secret.current?.reportValidity();
            return;
          }
          void run(discover, "", false);
        }}
      >
        {discovery ? "重新获取模型" : "获取模型"}
      </Button>
      {discovery && (
        <FieldDescription>
          {discovery.granted.length
            ? `已确认 ${discovery.granted.length} 个型号权限，其余待验证`
            : "仅密钥已验证，所选型号保存后仍需补充授权证据"}
        </FieldDescription>
      )}
      {(discovery || account || results.length > 0) && (
        <FieldSet>
          <FieldLegend variant="label">
            模型预设（已选 {selected.length} 个）
          </FieldLegend>
          {capabilities.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {["all", ...capabilities].map((value) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={category === value ? "secondary" : "ghost"}
                  aria-pressed={category === value}
                  onClick={() => setCategory(value)}
                >
                  {value === "all"
                    ? "全部"
                    : value === "audio.generate"
                      ? "语音生成"
                      : capabilityLabel(value)}
                </Button>
              ))}
            </div>
          )}
          <ItemGroup className="max-h-64 overflow-y-auto overscroll-contain">
            {visible.map((p) => {
              const binding = bindings.get(p.key);
              const pending =
                (binding?.state === "permission_pending" ||
                  binding?.state === "configuration_required") &&
                provider.models.find((model) => model.preset?.key === p.key);
              return (
                <Item key={p.key} size="sm">
                  <ItemContent>
                    <CheckField
                      label={
                        <>
                          <ProviderLogo adapterKey={p.adapter} iconOnly />
                          {p.name}
                        </>
                      }
                      checked={keys.includes(p.key)}
                      disabled={
                        busy ||
                        !discovery ||
                        (!keys.includes(p.key) && keys.length >= 100) ||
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
                    <ItemDescription>
                      {p.upstream}
                      {discovery &&
                        (discovery.granted.includes(p.key)
                          ? " · 已授权"
                          : " · 待验证")}
                    </ItemDescription>
                    {keys.includes(p.key) && (
                      <ItemDescription>
                        {p.default_price
                          ? priceSummary(
                              p.default_price,
                              p.protocols?.[0] ?? "",
                            )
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
                      {pending && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => onReview(pending)}
                        >
                          完善配置
                        </Button>
                      )}
                    </ItemActions>
                  )}
                </Item>
              );
            })}
          </ItemGroup>
        </FieldSet>
      )}
      {!account && choice === "new" && (
        <FormDetails label="高级配置">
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
        </FormDetails>
      )}
      {selected.length > 0 && (
        <FieldDescription>
          仅检查密钥和型号权限，不发起生成。符合条件的型号按供应商费率上架。
        </FieldDescription>
      )}
      {selected.some(
        (p) =>
          p.media_tariff?.meter === "image_tokens_v1" ||
          p.media_tariff?.meter === "reported_image_amount_v1",
      ) && (
        <FieldDescription>
          按量计费的图片模型每次授权上限为 10 元，生成前确认，按实际用量结算。
        </FieldDescription>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </Button>
        <Button
          type="button"
          disabled={
            busy ||
            (choice !== "new" && !account) ||
            !discovery ||
            !keys.length ||
            (!account && !name.trim())
          }
          onClick={() => {
            void run(submit, "已保存型号接入结果");
          }}
        >
          保存接入
        </Button>
      </DialogFooter>
    </FieldGroup>
  );
}
