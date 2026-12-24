"use client";

import { useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, Plus, Search, Zap } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { modelBrand, ProviderLogo } from "@/components/providers/provider-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RequestError } from "@/lib/request";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import {
  FieldSet,
  FieldLegend,
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemMedia,
} from "@/components/ui/item";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  createAiGatewayChannel,
  fetchAiGatewayChannelModels,
  updateAiGatewayChannel,
} from "@/api/aiGateway";
import { quickConnectAiGatewayChannel } from "@/api/gatewayAdmin";
import { capabilityLabels } from "./gateway-labels";

const CATEGORY_TABS = [
  { id: "all", label: "全部" },
  { id: "aggregator", label: "聚合平台" },
  { id: "vendor", label: "主流厂商" },
  { id: "custom", label: "自定义兼容" },
] as const;

const CAPABILITY_TABS: { id: "all" | API.GatewayCapability; label: string }[] =
  [
    { id: "all", label: "全部" },
    { id: "chat", label: "对话" },
    { id: "image", label: "图片" },
    { id: "video", label: "视频" },
    { id: "audio", label: "音频" },
    { id: "embedding", label: "向量" },
  ];

function channelFailure(error: unknown, action: "discover" | "quick" | "save") {
  if (error instanceof RequestError) {
    if (error.status === 401) return "登录已过期，请重新登录。";
    if (error.status === 403) return "当前账号没有管理供应商的权限。";
    if (error.status === 409) return "配置冲突，请刷新供应商列表后重试。";
    if (error.status === 429) return "请求过于频繁，请稍后重试。";
    if (!error.status || error.status === 504)
      return action === "discover"
        ? "获取模型超时，请检查网络后重试。"
        : "未能确认接入结果，请先刷新供应商列表，避免重复添加。";
    if (error.status === 502 || action === "discover")
      return "未能获取模型，请检查供应商地址、密钥和模型权限。";
    if (error.status === 400) return "请检查接入地址、密钥和模型配置。";
    if (error.status === 500 && action === "quick")
      return "已获取模型，保存供应商配置失败。请稍后重试。";
  }
  return action === "discover"
    ? "获取模型失败，请稍后重试。"
    : "保存供应商配置失败，请稍后重试。";
}

function CatalogFilters<T extends string>({
  label,
  groupLabel,
  search,
  onSearch,
  options,
  value,
  onFilter,
}: {
  label: string;
  groupLabel: string;
  search: string;
  onSearch: (text: string) => void;
  options: readonly { id: T; label: string }[];
  value: T;
  onFilter: (value: T) => void;
}) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-3">
      <InputGroup className="min-w-0 flex-[1_1_14rem]">
        <InputGroupInput
          type="search"
          aria-label={label}
          placeholder={label}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
        <InputGroupAddon>
          <Search aria-hidden />
        </InputGroupAddon>
      </InputGroup>
      <ToggleGroup
        type="single"
        size="sm"
        variant="outline"
        spacing={1}
        aria-label={groupLabel}
        value={value}
        onValueChange={(next) => {
          const selected = options.find((o) => o.id === next);
          if (selected) onFilter(selected.id);
        }}
        className="max-w-full flex-wrap"
      >
        {options.map((option) => (
          <ToggleGroupItem key={option.id} value={option.id}>
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

function formatContext(tokens?: number): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

function textReference(price?: API.PriceSpec) {
  if (!price?.currency) return null;
  const units = [
    ["输入", price.input_per_million],
    ["缓存", price.cached_per_million],
    ["输出", price.output_per_million],
  ].flatMap(([name, value]) =>
    typeof value === "number" ? [`${name} ${value}`] : [],
  );
  return units.length
    ? `参考价 · ${price.currency} / 百万 Token · ${units.join(" · ")}`
    : null;
}

export function ChannelEditorDialog({
  open,
  presets,
  initialChannel,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  presets: API.ProviderPreset[];
  initialChannel?: API.Channel;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  const isEdit = Boolean(initialChannel);
  const initialPreset =
    presets.find((p) => p.id === initialChannel?.preset_id) ??
    presets.find((p) => p.id === "openrouter") ??
    presets[0];

  const [step, setStep] = useState<0 | 1>(isEdit ? 1 : 0);
  const [presetCategory, setPresetCategory] = useState<string>("all");
  const [presetSearch, setPresetSearch] = useState("");
  const [selectedPreset, setSelectedPreset] = useState<
    API.ProviderPreset | undefined
  >(initialPreset);

  const [name, setName] = useState(
    initialChannel?.name ?? initialPreset?.name ?? "",
  );
  const [baseURL, setBaseURL] = useState(
    initialChannel?.base_url ?? initialPreset?.default_base_url ?? "",
  );
  const [apiFormat, setApiFormat] = useState<string>(
    initialChannel?.api_format ?? initialPreset?.api_format ?? "openai",
  );
  const [apiKey, setApiKey] = useState("");
  const [accessKeyID, setAccessKeyID] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [maxConcurrency, setMaxConcurrency] = useState("16");
  const [rpmLimit, setRpmLimit] = useState("600");
  const [allowPrivate, setAllowPrivate] = useState(
    Boolean(initialChannel?.extra_config?.allow_private_network),
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [catalogModels, setCatalogModels] = useState<API.CatalogModel[]>(() => {
    const fromExisting: API.CatalogModel[] = (
      initialChannel?.selected_models ?? []
    ).map((m) => ({
      id: m.upstream_model_id,
      logical_code: m.logical_code,
      display_name: m.display_name || m.upstream_model_id,
      capability: m.capability,
      protocol: m.protocol,
      source: "configured",
    }));
    return fromExisting;
  });
  const [selectedMap, setSelectedMap] = useState<
    Record<string, API.ChannelModelSelection>
  >(() => {
    const map: Record<string, API.ChannelModelSelection> = {};
    for (const m of initialChannel?.selected_models ?? []) {
      if (m.enabled && m.upstream_model_id) {
        map[m.upstream_model_id] = m;
      }
    }
    return map;
  });

  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [fetchNotice, setFetchNotice] = useState<string>("");
  const [modelSearch, setModelSearch] = useState("");
  const [capabilityFilter, setCapabilityFilter] = useState<
    "all" | API.GatewayCapability
  >("all");
  const [onlySelected, setOnlySelected] = useState(false);
  const [manualModelID, setManualModelID] = useState("");
  const [manualCap, setManualCap] = useState<API.GatewayCapability>("chat");

  const filteredPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    return presets.filter((p) => {
      if (presetCategory !== "all" && p.category !== presetCategory) {
        return false;
      }
      if (!q) return true;
      return (
        (p.name ?? "").toLowerCase().includes(q) ||
        (p.id ?? "").toLowerCase().includes(q) ||
        (p.subtitle ?? "").toLowerCase().includes(q)
      );
    });
  }, [presets, presetCategory, presetSearch]);

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return catalogModels.filter((m) => {
      if (onlySelected && !selectedMap[m.id ?? ""]) return false;
      if (capabilityFilter !== "all" && m.capability !== capabilityFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (m.id ?? "").toLowerCase().includes(q) ||
        (m.display_name ?? "").toLowerCase().includes(q) ||
        (m.logical_code ?? "").toLowerCase().includes(q)
      );
    });
  }, [catalogModels, modelSearch, capabilityFilter, onlySelected, selectedMap]);

  const selectedCount = Object.keys(selectedMap).length;
  const isCustom = selectedPreset?.id === "compatible";
  const isAKSK = selectedPreset?.auth_mode === "ak_sk";

  const requestID = useRef(0);
  const [loaded, setLoaded] = useState(false);
  const [manualOnly, setManualOnly] = useState(false);
  const ready =
    !!baseURL.trim() &&
    (isAKSK
      ? (isEdit && !accessKeyID.trim() && !secretKey.trim()) ||
        (!!accessKeyID.trim() && !!secretKey.trim())
      : isEdit || !!apiKey.trim());
  const largeCatalog = catalogModels.length > 6;
  const showModels = loaded || (isEdit && catalogModels.length > 0);

  function resetDiscovery() {
    setFailure("");
    requestID.current++;
    setFetching(false);
    setLoaded(false);
    setManualOnly(false);
    setFetchNotice("");
    setModelSearch("");
    setCapabilityFilter("all");
    setOnlySelected(false);
    setManualModelID("");
    setManualCap("chat");
    if (!isEdit) {
      setCatalogModels([]);
      setSelectedMap({});
    } else {
      setCatalogModels((prev) =>
        prev.filter((item) => !!selectedMap[item.id ?? ""]),
      );
    }
  }

  function choosePreset(preset: API.ProviderPreset) {
    setSelectedPreset(preset);
    setName(preset.id === "compatible" ? "" : (preset.name ?? ""));
    setBaseURL(preset.default_base_url ?? "");
    setApiFormat(preset.api_format ?? "openai");
    resetDiscovery();
    setApiKey("");
    setSecretKey("");
    setAccessKeyID("");
    setAllowPrivate(false);
    setAdvancedOpen(false);
    setStep(1);
  }

  async function handleFetchModels() {
    if (!ready || saving || fetching) return;
    resetDiscovery();
    const current = requestID.current;
    setFetching(true);
    setFetchNotice("");
    try {
      const res = await fetchAiGatewayChannelModels(
        {
          ...(initialChannel?.id ? { channel_id: initialChannel.id } : {}),
          preset_id: selectedPreset?.id ?? "compatible",
          api_format: apiFormat as API.APIFormat,
          base_url: baseURL.trim(),
          ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
          ...(accessKeyID.trim() ? { access_key_id: accessKeyID.trim() } : {}),
          ...(secretKey.trim() ? { secret_key: secretKey.trim() } : {}),
          allow_private_network: allowPrivate,
        },
        { timeout: 30_000 },
      );
      if (current !== requestID.current) return;

      const discovered =
        res.source === "live" && res.verified ? (res.models ?? []) : [];
      const manual =
        res.source === "auth_only" ||
        (isCustom &&
          res.verified === true &&
          !discovered.length &&
          res.supports_manual_models === true);
      setManualOnly(manual);
      setLoaded(manual || discovered.length > 0);
      // Merge newly fetched models while preserving any manually added or already selected models.
      setCatalogModels((prev) => {
        const byID = new Map<string, API.CatalogModel>();
        for (const m of discovered) {
          if (m.id) byID.set(m.id.toLowerCase(), m);
        }
        for (const old of isEdit ? prev : []) {
          if (
            old.id &&
            selectedMap[old.id] &&
            !byID.has(old.id.toLowerCase())
          ) {
            byID.set(old.id.toLowerCase(), old);
          }
        }
        return Array.from(byID.values());
      });
      if (manual) setFetchNotice(res.warning || "请手动添加模型 ID。");
      else if (!discovered.length)
        setFetchNotice("未获取到模型，请检查密钥与模型权限。");
    } catch (err) {
      if (current !== requestID.current) return;
      setFailure(channelFailure(err, "discover"));
    } finally {
      if (current === requestID.current) setFetching(false);
    }
  }

  function selectModels(items: API.CatalogModel[], checked: boolean) {
    setSelectedMap((prev) => {
      const next = { ...prev };
      for (const item of items) {
        const id = item.id;
        if (!id) continue;
        if (!checked) {
          delete next[id];
          continue;
        }
        next[id] ??= {
          upstream_model_id: id,
          logical_code: item.logical_code,
          display_name: item.display_name || id,
          capability: item.capability,
          protocol: item.protocol,
          enabled: true,
          priority: 0,
          weight: 100,
          purchase_price: item.price_reference,
        };
      }
      return next;
    });
  }

  function handleAddManualModel() {
    const id = manualModelID.trim();
    if (!id) return;
    const item: API.CatalogModel = {
      id,
      display_name: id,
      capability: manualCap,
      source: "manual",
    };
    setCatalogModels((prev) => {
      if (prev.some((m) => (m.id ?? "").toLowerCase() === id.toLowerCase())) {
        return prev;
      }
      return [item, ...prev];
    });
    selectModels([item], true);
    setManualModelID("");
  }

  async function handleQuickConnect() {
    if (!ready || fetching || saving || isEdit) return;
    setFailure("");
    setSaving(true);
    try {
      const res = await quickConnectAiGatewayChannel({
        preset_id: selectedPreset?.id ?? "compatible",
        api_format: apiFormat as API.APIFormat,
        base_url: baseURL.trim(),
        name: name.trim() || selectedPreset?.name || baseURL.trim(),
        allow_private_network: allowPrivate,
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        ...(accessKeyID.trim() ? { access_key_id: accessKeyID.trim() } : {}),
        ...(secretKey.trim() ? { secret_key: secretKey.trim() } : {}),
      });
      toast.success(
        `已接入 ${res.total_models} 个模型，请在模型与路由中查看可用状态。`,
      );
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setFailure(channelFailure(err, "quick"));
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    if (
      !ready ||
      fetching ||
      saving ||
      (!isEdit && (!loaded || !selectedCount))
    )
      return;
    setFailure("");
    setSaving(true);
    try {
      const payload: API.SaveChannelInput = {
        name: name.trim() || selectedPreset?.name || baseURL.trim(),
        preset_id: selectedPreset?.id ?? "compatible",
        api_format: apiFormat as API.APIFormat,
        base_url: baseURL.trim(),
        enabled: initialChannel?.enabled ?? true,
        extra_config: {
          ...(initialChannel?.extra_config ?? {}),
          allow_private_network: allowPrivate,
        },
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        ...(accessKeyID.trim() ? { access_key_id: accessKeyID.trim() } : {}),
        ...(secretKey.trim() ? { secret_key: secretKey.trim() } : {}),
        max_concurrency: Number(maxConcurrency) || 16,
        rpm_limit: Number(rpmLimit) || 600,
        selected_models: Object.values(selectedMap),
      };
      if (initialChannel?.id) {
        await updateAiGatewayChannel({ id: initialChannel.id }, payload);
      } else {
        await createAiGatewayChannel(payload);
      }
      toast.success("供应商配置已保存");
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setFailure(channelFailure(err, "save"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[90dvh] min-h-0 flex-col overflow-hidden [@media(max-height:28rem)]:overflow-y-auto",
          step === 0 || largeCatalog || manualOnly || (isCustom && step === 1)
            ? "sm:max-w-3xl"
            : "sm:max-w-md",
        )}
      >
        <DialogHeader className="shrink-0 pr-8">
          <div className="flex items-center gap-2">
            {step === 1 && !isEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={saving}
                onClick={() => {
                  resetDiscovery();
                  setStep(0);
                }}
                aria-label="返回选择供应商"
              >
                <ArrowLeft />
              </Button>
            )}
            {step === 1 && selectedPreset && (
              <ProviderLogo
                adapterKey={selectedPreset.icon ?? selectedPreset.id}
                iconOnly
                className="size-7"
              />
            )}
            <div className="flex min-w-0 flex-col gap-1.5 wrap-anywhere">
              <DialogTitle>
                {isEdit
                  ? `配置供应商 · ${initialChannel?.name}`
                  : step === 0
                    ? "添加模型供应商"
                    : `接入 ${selectedPreset?.name ?? "供应商"}`}
              </DialogTitle>
              <DialogDescription>
                {step === 0
                  ? "选择供应商或接入 OpenAI 兼容服务。"
                  : "获取模型后，勾选并核价。"}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {step === 0 ? (
          <>
            <CatalogFilters
              label="搜索供应商"
              groupLabel="供应商分类"
              search={presetSearch}
              onSearch={setPresetSearch}
              options={CATEGORY_TABS}
              value={presetCategory}
              onFilter={setPresetCategory}
            />
            <div className="-m-1 min-h-0 grow overflow-y-auto overscroll-contain p-1 [@media(max-height:28rem)]:shrink-0">
              {filteredPresets.length ? (
                <ul className="grid gap-2.5 sm:grid-cols-2">
                  {filteredPresets.map((preset) => (
                    <li key={preset.id} className="min-w-0">
                      <Item
                        asChild
                        variant="outline"
                        className="h-full flex-nowrap gap-3 text-left whitespace-normal"
                      >
                        <Button
                          variant="ghost"
                          type="button"
                          onClick={() => choosePreset(preset)}
                        >
                          <ItemMedia className="size-10 rounded-lg bg-muted">
                            <ProviderLogo
                              adapterKey={preset.icon ?? preset.id}
                              iconOnly
                              className="size-6"
                            />
                          </ItemMedia>
                          <ItemContent className="min-w-0 wrap-anywhere">
                            <ItemTitle className="max-w-full flex-wrap overflow-visible">
                              {preset.name}
                              {preset.category === "aggregator" && (
                                <Badge variant="secondary">聚合</Badge>
                              )}
                              {preset.auth_mode === "ak_sk" && (
                                <Badge variant="outline">AK/SK</Badge>
                              )}
                            </ItemTitle>
                            <ItemDescription className="line-clamp-none text-pretty">
                              {preset.subtitle}
                            </ItemDescription>
                          </ItemContent>
                        </Button>
                      </Item>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>未找到供应商</EmptyTitle>
                    <EmptyDescription>请更换关键词或分类。</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </div>
          </>
        ) : (
          <div className="-m-1 min-h-0 grow overflow-y-auto overscroll-contain p-1 [@media(max-height:28rem)]:shrink-0">
            <div className="flex min-w-0 flex-col gap-5">
              {/* Step 1A: Minimal Credential Input */}
              <FieldGroup className="gap-3">
                {isCustom && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field className="min-w-0 gap-1.5">
                      <FieldLabel htmlFor="gw-channel-name">
                        服务名称
                      </FieldLabel>
                      <Input
                        id="gw-channel-name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="如：我的中转站 / 自建 vLLM"
                      />
                    </Field>
                    <Field className="min-w-0 gap-1.5">
                      <FieldLabel htmlFor="gw-channel-format">
                        接口协议
                      </FieldLabel>
                      <Select
                        value={apiFormat}
                        onValueChange={(v) => {
                          resetDiscovery();
                          setApiFormat(v);
                        }}
                      >
                        <SelectTrigger id="gw-channel-format">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="openai">
                              OpenAI 兼容 (/v1)
                            </SelectItem>
                            <SelectItem value="anthropic">
                              Anthropic Messages
                            </SelectItem>
                            <SelectItem value="gemini">
                              Google Gemini
                            </SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>
                )}

                {isCustom && (
                  <Field className="min-w-0 gap-1.5">
                    <FieldLabel htmlFor="gw-channel-baseurl">
                      接口地址（Base URL）
                    </FieldLabel>
                    <Input
                      id="gw-channel-baseurl"
                      value={baseURL}
                      onChange={(e) => {
                        resetDiscovery();
                        setBaseURL(e.target.value);
                      }}
                      placeholder="https://api.example.com/v1"
                    />
                  </Field>
                )}

                {isAKSK ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field className="min-w-0 gap-1.5">
                      <FieldLabel htmlFor="gw-ak">Access Key ID</FieldLabel>
                      <Input
                        id="gw-ak"
                        type="password"
                        autoComplete="new-password"
                        value={accessKeyID}
                        onChange={(e) => {
                          resetDiscovery();
                          setAccessKeyID(e.target.value);
                        }}
                        placeholder={
                          isEdit ? "留空保持现有密钥不变" : "填写 Access Key ID"
                        }
                      />
                    </Field>
                    <Field className="min-w-0 gap-1.5">
                      <FieldLabel htmlFor="gw-sk">Secret Access Key</FieldLabel>
                      <Input
                        id="gw-sk"
                        type="password"
                        autoComplete="new-password"
                        value={secretKey}
                        onChange={(e) => {
                          resetDiscovery();
                          setSecretKey(e.target.value);
                        }}
                        placeholder={
                          isEdit
                            ? "留空保持现有密钥不变"
                            : "填写 Secret Access Key"
                        }
                      />
                    </Field>
                  </div>
                ) : (
                  <Field className="min-w-0 gap-1.5">
                    <div className="flex items-center justify-between">
                      <FieldLabel htmlFor="gw-apikey">API Key</FieldLabel>
                      {selectedPreset?.keys_url && (
                        <a
                          href={selectedPreset.keys_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-muted-foreground underline hover:text-foreground"
                        >
                          获取密钥 →
                        </a>
                      )}
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id="gw-apikey"
                        type="password"
                        autoComplete="new-password"
                        value={apiKey}
                        onChange={(e) => {
                          resetDiscovery();
                          setApiKey(e.target.value);
                        }}
                        placeholder={
                          isEdit
                            ? "留空使用已保存密钥，或粘贴新 Key 追加"
                            : `粘贴 API Key`
                        }
                        className="sm:flex-1"
                      />
                    </div>
                  </Field>
                )}

                {failure && (
                  <Alert variant="destructive">
                    <AlertDescription>{failure}</AlertDescription>
                  </Alert>
                )}
                {!failure && fetchNotice && (
                  <p role="status" className="text-xs text-muted-foreground">
                    {fetchNotice}
                  </p>
                )}

                {/* Collapsible Advanced Settings */}
                <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                  <CollapsibleTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className="group w-full justify-between"
                    >
                      高级配置
                      <ChevronDown
                        data-icon="inline-end"
                        className="transition-transform group-data-[state=open]:rotate-180"
                      />
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-3 flex flex-col gap-3">
                    {!isCustom && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field className="min-w-0 gap-1.5">
                          <FieldLabel htmlFor="gw-adv-name" className="text-xs">
                            自定义显示名称
                          </FieldLabel>
                          <Input
                            id="gw-adv-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder={selectedPreset?.name}
                          />
                        </Field>
                        <Field className="min-w-0 gap-1.5">
                          <FieldLabel htmlFor="gw-adv-url" className="text-xs">
                            自定义 Base URL
                          </FieldLabel>
                          <Input
                            id="gw-adv-url"
                            value={baseURL}
                            onChange={(e) => {
                              resetDiscovery();
                              setBaseURL(e.target.value);
                            }}
                          />
                        </Field>
                      </div>
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field className="min-w-0 gap-1.5">
                        <FieldLabel htmlFor="gw-conc" className="text-xs">
                          并发上限
                        </FieldLabel>
                        <Input
                          id="gw-conc"
                          type="number"
                          min={1}
                          value={maxConcurrency}
                          onChange={(e) => setMaxConcurrency(e.target.value)}
                        />
                      </Field>
                      <Field className="min-w-0 gap-1.5">
                        <FieldLabel htmlFor="gw-rpm" className="text-xs">
                          每分钟请求上限 (RPM)
                        </FieldLabel>
                        <Input
                          id="gw-rpm"
                          type="number"
                          min={1}
                          value={rpmLimit}
                          onChange={(e) => setRpmLimit(e.target.value)}
                        />
                      </Field>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 wrap-anywhere">
                        <FieldLabel htmlFor="gw-private" className="text-xs">
                          允许内网 / 本机端点（仅限自建 Ollama / vLLM）
                        </FieldLabel>
                      </div>
                      <Switch
                        id="gw-private"
                        checked={allowPrivate}
                        onCheckedChange={(v) => {
                          resetDiscovery();
                          setAllowPrivate(v);
                        }}
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </FieldGroup>

              {showModels && (
                <FieldSet
                  className="min-w-0 gap-3"
                  disabled={saving || fetching}
                >
                  <FieldLegend className="sr-only">选择模型</FieldLegend>
                  {catalogModels.length > 0 && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant="secondary">
                            已选 {selectedCount} / {catalogModels.length}
                          </Badge>
                        </div>
                        {largeCatalog && (
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setOnlySelected((v) => !v)}
                            >
                              {onlySelected ? "显示全部" : "仅看已选"}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => selectModels(filteredModels, true)}
                              disabled={filteredModels.length === 0}
                            >
                              全选当前
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setSelectedMap({})}
                              disabled={selectedCount === 0}
                            >
                              清空
                            </Button>
                          </div>
                        )}
                      </div>

                      {largeCatalog && (
                        <CatalogFilters
                          label="搜索模型 ID 或名称"
                          groupLabel="模型能力"
                          search={modelSearch}
                          onSearch={setModelSearch}
                          options={CAPABILITY_TABS.filter(
                            (tab) =>
                              tab.id === "all" ||
                              catalogModels.some(
                                (m) => m.capability === tab.id,
                              ),
                          )}
                          value={capabilityFilter}
                          onFilter={setCapabilityFilter}
                        />
                      )}
                    </>
                  )}
                  {(manualOnly || isCustom) && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                      <Input
                        value={manualModelID}
                        onChange={(e) => setManualModelID(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddManualModel();
                          }
                        }}
                        aria-label="上游模型 ID"
                        placeholder="输入上游模型 ID"
                        className="col-span-2 sm:col-span-1"
                      />
                      <Select
                        value={manualCap}
                        onValueChange={(v) =>
                          setManualCap(v as API.GatewayCapability)
                        }
                      >
                        <SelectTrigger
                          aria-label="模型能力"
                          className="w-full sm:w-24"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="chat">对话</SelectItem>
                            <SelectItem value="image">图片</SelectItem>
                            <SelectItem value="video">视频</SelectItem>
                            <SelectItem value="audio">音频</SelectItem>
                            <SelectItem value="embedding">向量</SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleAddManualModel}
                        disabled={!manualModelID.trim()}
                      >
                        <Plus data-icon="inline-start" />
                        添加
                      </Button>
                    </div>
                  )}

                  {catalogModels.length > 0 && (
                    <div className="divide-y rounded-lg border">
                      {filteredModels.length === 0 ? (
                        <Empty>
                          <EmptyHeader>
                            <EmptyTitle>暂无匹配模型</EmptyTitle>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        filteredModels.map((item) => {
                          const itemID = item.id ?? "";
                          const checked = Boolean(selectedMap[itemID]);
                          const ctxLabel = formatContext(item.context_window);
                          const reference = textReference(item.price_reference);
                          return (
                            <Label
                              key={itemID}
                              className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 hover:bg-muted/40"
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(v) =>
                                  selectModels([item], Boolean(v))
                                }
                              />
                              <ProviderLogo
                                iconOnly
                                adapterKey={modelBrand(
                                  item.logical_code,
                                  selectedPreset?.icon ?? selectedPreset?.id,
                                )}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-medium wrap-anywhere">
                                    {item.display_name || itemID}
                                  </span>
                                  <Badge
                                    variant="outline"
                                    className="text-[11px]"
                                  >
                                    {item.capability
                                      ? (capabilityLabels[item.capability] ??
                                        item.capability)
                                      : "—"}
                                  </Badge>
                                  {ctxLabel && (
                                    <Badge
                                      variant="secondary"
                                      className="text-[11px]"
                                    >
                                      {ctxLabel}
                                    </Badge>
                                  )}
                                </div>
                                <div className="text-xs wrap-anywhere text-muted-foreground">
                                  {item.id}
                                </div>
                                {reference && (
                                  <div className="text-xs text-muted-foreground">
                                    {reference}
                                  </div>
                                )}
                              </div>
                            </Label>
                          );
                        })
                      )}
                    </div>
                  )}
                </FieldSet>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          {step === 1 && (
            <>
              {(!loaded || isEdit) && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleFetchModels}
                  disabled={!ready || fetching || saving}
                >
                  {fetching && <Spinner data-icon="inline-start" />}
                  拉取并自选模型
                </Button>
              )}
              {!isEdit && !loaded && (
                <Button
                  type="button"
                  onClick={() => void handleQuickConnect()}
                  disabled={!ready || fetching || saving}
                >
                  {saving ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Zap data-icon="inline-start" />
                  )}
                  一键验证并接入
                </Button>
              )}
              {(loaded || isEdit) && (
                <Button
                  type="button"
                  onClick={handleSave}
                  disabled={
                    saving || fetching || !ready || (!selectedCount && !isEdit)
                  }
                >
                  {saving && <Spinner data-icon="inline-start" />}
                  保存并生效
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
