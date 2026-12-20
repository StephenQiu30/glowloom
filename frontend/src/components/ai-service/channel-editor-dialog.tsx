"use client";

import { useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Loader2,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { ProviderLogo } from "@/components/providers/provider-logo";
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
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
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

function formatContext(tokens?: number): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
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

  // Connection fields (minimal BeefTV style: API Key + optional BaseURL/AK-SK)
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

  // Catalog & Model Selection (BeefTV ModelServiceCatalogStep)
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
    const curated = initialPreset?.curated_models ?? [];
    const seen = new Set(fromExisting.map((m) => (m.id ?? "").toLowerCase()));
    return [
      ...fromExisting,
      ...curated.filter((c) => !seen.has((c.id ?? "").toLowerCase())),
    ];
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

  function choosePreset(preset: API.ProviderPreset) {
    setSelectedPreset(preset);
    setName(preset.id === "compatible" ? "" : (preset.name ?? ""));
    setBaseURL(preset.default_base_url ?? "");
    setApiFormat(preset.api_format ?? "openai");
    setCatalogModels(preset.curated_models ?? []);
    setSelectedMap({});
    setFetchNotice("");
    setStep(1);
  }

  async function handleFetchModels() {
    if (!isEdit) {
      if (isAKSK && (!accessKeyID.trim() || !secretKey.trim())) {
        toast.error("请先填写 Access Key ID 和 Secret Key");
        return;
      }
      if (!isAKSK && !apiKey.trim()) {
        toast.error("请先填写 API Key");
        return;
      }
    }
    if (!baseURL.trim()) {
      toast.error("请先填写接口地址（Base URL）");
      return;
    }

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
      const discovered = res.models ?? [];
      // Merge newly fetched models while preserving any manually added or already selected models.
      setCatalogModels((prev) => {
        const byID = new Map<string, API.CatalogModel>();
        for (const m of discovered) {
          if (m.id) byID.set(m.id.toLowerCase(), m);
        }
        for (const old of prev) {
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
      if (res.warning) {
        setFetchNotice(res.warning);
      } else {
        setFetchNotice(
          `连接成功，已拉取 ${discovered.length} 个可用模型，勾选即可启用`,
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "获取模型失败，请检查地址与密钥";
      toast.error(msg);
    } finally {
      setFetching(false);
    }
  }

  function toggleModel(item: API.CatalogModel, checked: boolean) {
    const id = item.id ?? "";
    if (!id) return;
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (checked) {
        next[id] = {
          upstream_model_id: id,
          logical_code: item.logical_code,
          display_name: item.display_name || id,
          capability: item.capability,
          protocol: item.protocol || undefined,
          enabled: true,
          priority: 0,
          weight: 100,
          purchase_price: item.price_reference,
        };
      } else {
        delete next[id];
      }
      return next;
    });
  }

  function selectAllFiltered(checked: boolean) {
    setSelectedMap((prev) => {
      const next = { ...prev };
      for (const item of filteredModels) {
        const id = item.id ?? "";
        if (!id) continue;
        if (checked) {
          next[id] = {
            upstream_model_id: id,
            logical_code: item.logical_code,
            display_name: item.display_name || id,
            capability: item.capability,
            protocol: item.protocol || undefined,
            enabled: true,
            priority: 0,
            weight: 100,
            purchase_price: item.price_reference,
          };
        } else {
          delete next[id];
        }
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
    toggleModel(item, true);
    setManualModelID("");
  }

  async function handleSave() {
    if (!baseURL.trim()) {
      toast.error("请填写接口地址（Base URL）");
      return;
    }
    if (!isEdit) {
      if (isAKSK && (!accessKeyID.trim() || !secretKey.trim())) {
        toast.error("请填写 Access Key ID 和 Secret Key");
        return;
      }
      if (!isAKSK && !apiKey.trim()) {
        toast.error("请填写 API Key");
        return;
      }
    }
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
      toast.success(
        isEdit
          ? "供应商配置与模型已更新"
          : `已接入供应商并启用 ${selectedCount} 个模型`,
      );
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="border-b px-6 py-4">
          <div className="flex items-center gap-2">
            {step === 1 && !isEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => setStep(0)}
                aria-label="返回选择供应商"
              >
                <ArrowLeft className="size-4" />
              </Button>
            )}
            <div>
              <DialogTitle>
                {isEdit
                  ? `配置供应商 · ${initialChannel?.name}`
                  : step === 0
                    ? "添加模型供应商"
                    : `接入 ${selectedPreset?.name ?? "供应商"}`}
              </DialogTitle>
              <DialogDescription>
                {step === 0
                  ? "选择官方供应商、聚合平台，或接入任意 OpenAI 兼容中转站。"
                  : "填写 API Key，一键拉取并勾选想要开放的模型即可立即可用。"}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {step === 0 ? (
          <div className="flex flex-1 flex-col gap-4 overflow-hidden p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={presetSearch}
                  onChange={(e) => setPresetSearch(e.target.value)}
                  placeholder="搜索 OpenRouter、OpenAI、Anthropic、火山方舟、中转…"
                  className="pl-9"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {CATEGORY_TABS.map((tab) => (
                  <Button
                    key={tab.id}
                    type="button"
                    size="sm"
                    variant={presetCategory === tab.id ? "default" : "outline"}
                    onClick={() => setPresetCategory(tab.id)}
                  >
                    {tab.label}
                  </Button>
                ))}
              </div>
            </div>

            <ScrollArea className="max-h-[52vh] pr-2">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {filteredPresets.map((preset) => (
                  <Button
                    variant="outline"
                    key={preset.id}
                    type="button"
                    onClick={() => choosePreset(preset)}
                    className="h-auto items-start gap-3 p-3.5 text-left whitespace-normal"
                  >
                    <ProviderLogo
                      adapterKey={preset.icon}
                      iconOnly
                      className="mt-0.5 size-6 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium">
                          {preset.name}
                        </span>
                        {preset.category === "aggregator" && (
                          <Badge variant="secondary" className="text-[11px]">
                            聚合
                          </Badge>
                        )}
                        {preset.auth_mode === "ak_sk" && (
                          <Badge variant="outline" className="text-[11px]">
                            AK/SK
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                        {preset.subtitle}
                      </p>
                    </div>
                  </Button>
                ))}
              </div>
            </ScrollArea>
          </div>
        ) : (
          <ScrollArea className="flex-1 px-6 py-4">
            <div className="flex flex-col gap-5">
              {/* Step 1A: Minimal Credential Input */}
              <div className="space-y-3 rounded-lg border p-4">
                {isCustom && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="gw-channel-name">服务名称</Label>
                      <Input
                        id="gw-channel-name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="如：我的中转站 / 自建 vLLM"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="gw-channel-format">接口协议</Label>
                      <Select value={apiFormat} onValueChange={setApiFormat}>
                        <SelectTrigger id="gw-channel-format">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="openai">
                            OpenAI 兼容 (/v1)
                          </SelectItem>
                          <SelectItem value="anthropic">
                            Anthropic Messages
                          </SelectItem>
                          <SelectItem value="gemini">Google Gemini</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}

                {isCustom && (
                  <div className="space-y-1.5">
                    <Label htmlFor="gw-channel-baseurl">
                      接口地址（Base URL）
                    </Label>
                    <Input
                      id="gw-channel-baseurl"
                      value={baseURL}
                      onChange={(e) => setBaseURL(e.target.value)}
                      placeholder="https://api.example.com/v1"
                    />
                  </div>
                )}

                {isAKSK ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="gw-ak">Access Key ID</Label>
                      <Input
                        id="gw-ak"
                        type="password"
                        autoComplete="new-password"
                        value={accessKeyID}
                        onChange={(e) => setAccessKeyID(e.target.value)}
                        placeholder={
                          isEdit ? "留空保持现有密钥不变" : "填写 Access Key ID"
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="gw-sk">Secret Access Key</Label>
                      <Input
                        id="gw-sk"
                        type="password"
                        autoComplete="new-password"
                        value={secretKey}
                        onChange={(e) => setSecretKey(e.target.value)}
                        placeholder={
                          isEdit
                            ? "留空保持现有密钥不变"
                            : "填写 Secret Access Key"
                        }
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="gw-apikey">API Key</Label>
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
                    <div className="flex gap-2">
                      <Input
                        id="gw-apikey"
                        type="password"
                        autoComplete="new-password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          isEdit
                            ? "留空使用已保存密钥，或粘贴新 Key 追加"
                            : `粘贴 ${selectedPreset?.name ?? ""} API Key`
                        }
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleFetchModels}
                        disabled={fetching}
                      >
                        {fetching ? (
                          <Loader2 className="mr-1.5 size-4 animate-spin" />
                        ) : (
                          <RefreshCw className="mr-1.5 size-4" />
                        )}
                        获取模型
                      </Button>
                    </div>
                  </div>
                )}

                {isAKSK && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleFetchModels}
                    disabled={fetching}
                  >
                    {fetching ? (
                      <Loader2 className="mr-1.5 size-4 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-1.5 size-4" />
                    )}
                    加载可用模型
                  </Button>
                )}

                {fetchNotice && (
                  <p className="text-xs text-muted-foreground">{fetchNotice}</p>
                )}

                {/* Collapsible Advanced Settings */}
                <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                  <CollapsibleTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className="h-auto whitespace-normal"
                    >
                      <ChevronDown
                        className={`size-3.5 transition-transform ${advancedOpen ? "rotate-180" : ""}`}
                      />
                      高级配置（自定义名称、代理地址、并发/RPM 限额）
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-3 space-y-3 border-t pt-3">
                    {!isCustom && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label htmlFor="gw-adv-name" className="text-xs">
                            自定义显示名称
                          </Label>
                          <Input
                            id="gw-adv-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder={selectedPreset?.name}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="gw-adv-url" className="text-xs">
                            自定义 Base URL
                          </Label>
                          <Input
                            id="gw-adv-url"
                            value={baseURL}
                            onChange={(e) => setBaseURL(e.target.value)}
                          />
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="gw-conc" className="text-xs">
                          并发上限
                        </Label>
                        <Input
                          id="gw-conc"
                          type="number"
                          min={1}
                          value={maxConcurrency}
                          onChange={(e) => setMaxConcurrency(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="gw-rpm" className="text-xs">
                          每分钟请求上限 (RPM)
                        </Label>
                        <Input
                          id="gw-rpm"
                          type="number"
                          min={1}
                          value={rpmLimit}
                          onChange={(e) => setRpmLimit(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <div>
                        <Label htmlFor="gw-private" className="text-xs">
                          允许内网 / 本机端点（仅限自建 Ollama / vLLM）
                        </Label>
                      </div>
                      <Switch
                        id="gw-private"
                        checked={allowPrivate}
                        onCheckedChange={setAllowPrivate}
                      />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </div>

              {/* Step 1B: BeefTV ModelServiceCatalogStep */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">
                      选择要接入的模型
                    </span>
                    <Badge variant="secondary">已选 {selectedCount}</Badge>
                  </div>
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
                      onClick={() => selectAllFiltered(true)}
                      disabled={filteredModels.length === 0}
                    >
                      全选当前
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => selectAllFiltered(false)}
                      disabled={selectedCount === 0}
                    >
                      清空
                    </Button>
                  </div>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder="搜索模型 ID 或名称…"
                      className="pl-9"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {CAPABILITY_TABS.map((t) => (
                      <Button
                        key={t.id}
                        type="button"
                        size="sm"
                        variant={
                          capabilityFilter === t.id ? "default" : "outline"
                        }
                        onClick={() => setCapabilityFilter(t.id)}
                      >
                        {t.label}
                      </Button>
                    ))}
                  </div>
                </div>

                {/* Inline manual model ID fallback (BeefTV style) */}
                <div className="flex gap-2">
                  <Input
                    value={manualModelID}
                    onChange={(e) => setManualModelID(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddManualModel();
                      }
                    }}
                    placeholder="列表里没有？直接输入上游模型 ID 手动添加（如 gpt-5 / claude-sonnet-4）"
                    className="flex-1 text-xs"
                  />
                  <Select
                    value={manualCap}
                    onValueChange={(v) =>
                      setManualCap(v as API.GatewayCapability)
                    }
                  >
                    <SelectTrigger className="w-24 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="chat">对话</SelectItem>
                      <SelectItem value="image">图片</SelectItem>
                      <SelectItem value="video">视频</SelectItem>
                      <SelectItem value="audio">音频</SelectItem>
                      <SelectItem value="embedding">向量</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAddManualModel}
                    disabled={!manualModelID.trim()}
                  >
                    <Plus className="mr-1 size-3.5" />
                    添加
                  </Button>
                </div>

                <div className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                  {filteredModels.length === 0 ? (
                    <div className="p-6 text-center text-xs text-muted-foreground">
                      暂无匹配模型。填写 API Key
                      后点击「获取模型」，或在上方直接输入模型 ID 添加。
                    </div>
                  ) : (
                    filteredModels.map((item) => {
                      const itemID = item.id ?? "";
                      const checked = Boolean(selectedMap[itemID]);
                      const ctxLabel = formatContext(item.context_window);
                      return (
                        <Label
                          key={itemID}
                          className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 hover:bg-muted/40"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(v) =>
                              toggleModel(item, Boolean(v))
                            }
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">
                                {item.display_name || itemID}
                              </span>
                              <Badge variant="outline" className="text-[11px]">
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
                            <div className="truncate text-xs text-muted-foreground">
                              {item.id}
                              {item.price_reference?.input_per_million
                                ? ` · $${item.price_reference.input_per_million.toFixed(2)}/$${(item.price_reference.output_per_million ?? 0).toFixed(2)} /1M`
                                : ""}
                            </div>
                          </div>
                          {checked && (
                            <Check className="size-4 shrink-0 text-foreground" />
                          )}
                        </Label>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </ScrollArea>
        )}

        <DialogFooter className="border-t px-6 py-3.5">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          {step === 1 && (
            <Button type="button" onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 size-4 animate-spin" />}
              保存接入（{selectedCount} 个模型）
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
