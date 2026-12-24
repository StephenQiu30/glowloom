"use client";

import { useMemo, useRef, useState } from "react";
import useSWR from "swr";
import {
  AlertCircleIcon,
  Eye,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { modelBrand, ProviderLogo } from "@/components/providers/provider-logo";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  deleteAiGatewayChannel,
  getAiGatewayRequest,
  listAiGatewayChannels,
  listAiGatewayModels,
  listAiGatewayPresets,
  listAiGatewayRequests,
  updateAiGatewayChannel,
  updateAiGatewayModel,
} from "@/api/aiGateway";
import {
  type GatewayLogicalModel,
  deleteGatewayModel,
  getAiGatewayRequestSummary,
  getGatewayBillingConfig,
} from "@/api/gatewayAdmin";
import { getSessionGeneration } from "@/lib/request";
import {
  capabilityLabels,
  modelStatusLabels,
  pricingModeLabels,
} from "./gateway-labels";
import { BillingConfigDialog } from "./billing-config-dialog";
import { ChannelEditorDialog } from "./channel-editor-dialog";
import { CredentialManagerDialog } from "./credential-manager-dialog";
import { TariffPriceDisplay } from "./currency-price";
import { RequestCredits, AttemptUsage } from "./request-settlement";
import { ModelRoutesSheet } from "./model-routes-sheet";

const stateLabels: Record<string, string> = {
  sending: "派发中",
  received: "已收到回执",
  pending: "处理中",
  settled: "已完成",
  succeeded: "成功",
  released: "已释放",
  failed_pre_send: "未发送",
  failed: "失败",
  unknown: "待核对",
};

const originLabels: Record<string, string> = {
  agent: "Agent",
  agent_gateway: "Agent",
  creation: "创作",
  studio: "创作工作台",
  canvas: "画布",
  sdk: "公开 SDK",
};

function formatTime(iso: string) {
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export function UnifiedGatewayConsole({
  actorID,
  entry,
}: {
  actorID: string;
  entry: "models" | "providers" | "suppliers" | "requests";
}) {
  const gen = getSessionGeneration();
  const presetsQuery = useSWR(
    ["gw-presets", actorID, gen],
    async () => (await listAiGatewayPresets()).presets ?? [],
    { revalidateOnFocus: false },
  );
  const channelsQuery = useSWR(
    entry === "providers" || entry === "suppliers" || entry === "models"
      ? ["gw-channels", actorID, gen]
      : null,
    async () => (await listAiGatewayChannels()).channels ?? [],
    { revalidateOnFocus: false },
  );
  const modelsQuery = useSWR(
    entry === "models" ? ["gw-models", actorID, gen] : null,
    async () =>
      ((await listAiGatewayModels()).models ?? []) as GatewayLogicalModel[],
    { revalidateOnFocus: false },
  );
  const billingConfigQuery = useSWR(
    entry === "models" || entry === "providers" || entry === "suppliers"
      ? ["gw-billing-config", actorID, gen]
      : null,
    async () => await getGatewayBillingConfig(),
    { revalidateOnFocus: false },
  );

  // Editor dialogs & sheets
  const [billingOpen, setBillingOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<API.Channel | undefined>(
    undefined,
  );
  const [credChannel, setCredChannel] = useState<API.Channel | undefined>(
    undefined,
  );
  const [deletingChannel, setDeletingChannel] = useState<
    API.Channel | undefined
  >(undefined);
  const requestTrigger = useRef<HTMLButtonElement>(null);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const [editingModel, setEditingModel] = useState<
    API.LogicalModel | undefined
  >(undefined);
  const [deletingModel, setDeletingModel] = useState<
    GatewayLogicalModel | undefined
  >(undefined);

  // Filters
  const [search, setSearch] = useState("");
  const [capFilter, setCapFilter] = useState<"all" | API.GatewayCapability>(
    "all",
  );

  // Requests tab state
  const [reqIDQuery, setReqIDQuery] = useState("");
  const [reqStateFilter, setReqStateFilter] = useState("all");
  const [reqModelFilter, setReqModelFilter] = useState("");
  const [selectedRequest, setSelectedRequest] = useState<
    API.RequestLogRecord | undefined
  >(undefined);
  const [detailLoading, setDetailLoading] = useState(false);

  const requestsQuery = useSWR(
    entry === "requests"
      ? [
          "gw-requests",
          actorID,
          gen,
          reqIDQuery,
          reqModelFilter,
          reqStateFilter,
        ]
      : null,
    async () =>
      (
        await listAiGatewayRequests({
          id: reqIDQuery.trim() || undefined,
          model: reqModelFilter.trim() || undefined,
          state: reqStateFilter === "all" ? undefined : reqStateFilter,
        })
      ).requests ?? [],
    { revalidateOnFocus: false },
  );
  const requestSummaryQuery = useSWR(
    entry === "requests"
      ? ["gw-requests-summary", actorID, gen, reqModelFilter, reqStateFilter]
      : null,
    async () =>
      await getAiGatewayRequestSummary({
        model: reqModelFilter.trim() || undefined,
        state: reqStateFilter === "all" ? undefined : reqStateFilter,
      }),
    { revalidateOnFocus: false },
  );

  const presets = presetsQuery.data ?? [];
  const channels = useMemo(
    () => channelsQuery.data ?? [],
    [channelsQuery.data],
  );
  const models = useMemo(() => modelsQuery.data ?? [], [modelsQuery.data]);
  const requests = requestsQuery.data ?? [];

  const filteredChannels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (c) =>
        (c.name ?? "").toLowerCase().includes(q) ||
        (c.preset_id ?? "").toLowerCase().includes(q) ||
        (c.base_url ?? "").toLowerCase().includes(q),
    );
  }, [channels, search]);

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      if (capFilter !== "all" && m.capability !== capFilter) return false;
      if (!q) return true;
      return (
        (m.code ?? "").toLowerCase().includes(q) ||
        (m.name ?? "").toLowerCase().includes(q) ||
        (m.configured_routes ?? m.routes ?? []).some(
          (r) =>
            (r.channel_name ?? "").toLowerCase().includes(q) ||
            (r.upstream_model_id ?? "").toLowerCase().includes(q),
        )
      );
    });
  }, [models, capFilter, search]);

  async function refreshAll() {
    await Promise.all([
      channelsQuery.mutate(),
      modelsQuery.mutate(),
      requestsQuery.mutate(),
    ]);
  }

  function openAddChannel() {
    setEditingChannel(undefined);
    setEditorOpen(true);
  }

  function openEditChannel(ch: API.Channel) {
    setEditingChannel(ch);
    setEditorOpen(true);
  }

  async function confirmDeleteModel() {
    if (!deletingModel?.id) return;
    try {
      await deleteGatewayModel(deletingModel.id);
      toast.success(`已删除模型「${deletingModel.name}」`);
      setDeletingModel(undefined);
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除模型失败");
    }
  }

  async function toggleChannelEnabled(ch: API.Channel, enabled: boolean) {
    if (!ch.id) return;
    try {
      await updateAiGatewayChannel(
        { id: ch.id },
        {
          name: ch.name,
          preset_id: ch.preset_id,
          api_format: ch.api_format,
          base_url: ch.base_url,
          enabled,
          headers: ch.headers,
          extra_config: ch.extra_config,
        },
      );
      toast.success(enabled ? `已启用 ${ch.name}` : `已停用 ${ch.name}`);
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "切换状态失败");
    }
  }

  async function confirmDeleteChannel() {
    if (!deletingChannel?.id) return;
    try {
      await deleteAiGatewayChannel({ id: deletingChannel.id });
      toast.success(`已删除供应商 ${deletingChannel.name}`);
      setDeletingChannel(undefined);
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  }

  async function toggleModelEnabled(m: API.LogicalModel, enabled: boolean) {
    if (!m.id) return;
    try {
      await updateAiGatewayModel({ id: m.id }, { enabled });
      toast.success(enabled ? `已启用 ${m.name}` : `已停用 ${m.name}`);
      await modelsQuery.mutate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "切换模型状态失败");
    }
  }

  async function openRequestDetail(id: string) {
    setDetailLoading(true);
    try {
      const detail = await getAiGatewayRequest({ id });
      setSelectedRequest(detail);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "读取请求详情失败");
    } finally {
      setDetailLoading(false);
    }
  }

  return (
    <div className="admin-page">
      <h1 className="sr-only">AI 网关</h1>

      {/* TAB 1: PROVIDERS / CHANNELS */}
      {(entry === "providers" || entry === "suppliers") && (
        <>
          <PageActionToolbar
            label="供应商管理工具栏"
            filters={
              <InputGroup className="min-w-0 flex-1 max-w-xs">
                <InputGroupInput
                  type="search"
                  aria-label="搜索供应商名称或接口地址"
                  placeholder="搜索供应商名称或接口地址"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <InputGroupAddon>
                  <Search aria-hidden />
                </InputGroupAddon>
              </InputGroup>
            }
          >
            <Button
              type="button"
              variant="outline"
              onClick={() => void refreshAll()}
            >
              <RefreshCw data-icon="inline-start" />
              刷新
            </Button>
            <Button type="button" onClick={openAddChannel}>
              <Plus data-icon="inline-start" />
              添加供应商
            </Button>
          </PageActionToolbar>

          {channelsQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Spinner />
              正在加载供应商配置…
            </div>
          ) : filteredChannels.length === 0 ? (
            <Empty className="border py-12">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Layers />
                </EmptyMedia>
                <EmptyTitle>尚未接入任何供应商</EmptyTitle>
                <EmptyDescription>
                  支持 OpenRouter、OpenAI、Anthropic、Google
                  Gemini、DeepSeek、火山方舟及任意 OpenAI 兼容中转，填 API Key
                  勾选模型即可使用。
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" onClick={openAddChannel}>
                  <Plus data-icon="inline-start" />
                  立即添加供应商
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {filteredChannels.map((ch) => {
                const activeCreds = (ch.credentials ?? []).filter(
                  (c) => c.state === "active",
                );
                return (
                  <Card key={ch.id} className="justify-between">
                    <CardHeader>
                      <div className="flex min-w-0 items-center gap-3">
                        <ProviderLogo
                          adapterKey={ch.preset_id}
                          logoAssetID={ch.logo_asset_id}
                          logoUrl={ch.logo_url}
                          iconOnly
                          className="size-7 shrink-0"
                        />
                        <div className="min-w-0">
                          <CardTitle className="truncate">{ch.name}</CardTitle>
                          <CardDescription className="truncate text-xs">
                            {ch.base_url}
                          </CardDescription>
                        </div>
                      </div>
                      <CardAction>
                        <Switch
                          checked={ch.enabled}
                          onCheckedChange={(v) =>
                            void toggleChannelEnabled(ch, v)
                          }
                          aria-label={`切换 ${ch.name} 启停状态`}
                        />
                      </CardAction>
                    </CardHeader>
                    <CardContent className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="secondary">
                        已启用 {ch.model_count} 个模型
                      </Badge>
                      <Badge variant="outline">
                        {activeCreds.length} 把可用 Key
                      </Badge>
                      {activeCreds.slice(0, 2).map((cr) => (
                        <code
                          key={cr.id}
                          className="rounded bg-muted px-1.5 py-0.5 text-xs"
                        >
                          ••••{cr.key_last4 || "****"}
                        </code>
                      ))}
                    </CardContent>
                    <CardFooter className="flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openEditChannel(ch)}
                      >
                        <Settings2 data-icon="inline-start" />
                        配置模型
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setCredChannel(ch)}
                      >
                        <KeyRound data-icon="inline-start" />
                        管理密钥
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-auto text-destructive hover:text-destructive"
                        onClick={() => setDeletingChannel(ch)}
                      >
                        <Trash2 data-icon="inline-start" />
                        删除
                      </Button>
                    </CardFooter>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* TAB 2: UNIFIED LOGICAL MODELS & ROUTING */}
      {entry === "models" && (
        <>
          <PageActionToolbar
            label="模型与路由工具栏"
            filters={
              <>
                <InputGroup className="min-w-0 flex-1 max-w-xs">
                  <InputGroupInput
                    type="search"
                    aria-label="搜索模型名称、统一 ID 或供应商"
                    placeholder="搜索模型名称、统一 ID 或供应商"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <InputGroupAddon>
                    <Search aria-hidden />
                  </InputGroupAddon>
                </InputGroup>
                <Select
                  value={capFilter}
                  onValueChange={(v) =>
                    setCapFilter(v as "all" | API.GatewayCapability)
                  }
                >
                  <SelectTrigger className="w-24 shrink-0 sm:w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">全部能力</SelectItem>
                      <SelectItem value="chat">对话</SelectItem>
                      <SelectItem value="image">图片</SelectItem>
                      <SelectItem value="video">视频</SelectItem>
                      <SelectItem value="audio">音频</SelectItem>
                      <SelectItem value="embedding">向量</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </>
            }
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="计费基准"
                  onClick={() => setBillingOpen(true)}
                >
                  <Settings2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                计费基准 · $1=¥{billingConfigQuery.data?.usd_to_cny_rate || "8"}{" "}
                · {billingConfigQuery.data?.default_sale_multiplier || "1.1"}x
              </TooltipContent>
            </Tooltip>
            <Button
              type="button"
              variant="outline"
              onClick={() => void refreshAll()}
            >
              <RefreshCw data-icon="inline-start" />
              刷新
            </Button>
            <Button type="button" onClick={openAddChannel}>
              <Plus data-icon="inline-start" />
              添加供应商
            </Button>
          </PageActionToolbar>

          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>模型</TableHead>
                  <TableHead>能力</TableHead>
                  <TableHead>路由渠道</TableHead>
                  <TableHead>基准单价</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {modelsQuery.isLoading ? (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="py-12 text-center text-muted-foreground"
                    >
                      正在加载统一模型列表…
                    </TableCell>
                  </TableRow>
                ) : filteredModels.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="py-12 text-center text-muted-foreground"
                    >
                      暂无已接入模型，请点击右上角「添加供应商」填写 API Key
                      即可一键接入。
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredModels.map((rawModel, mIdx) => {
                    const m = rawModel as GatewayLogicalModel;
                    const activeRoutes = (
                      m.configured_routes ??
                      m.routes ??
                      []
                    ).filter(
                      (r) =>
                        r.enabled !== false &&
                        r.channel_enabled !== false &&
                        r.has_active_credential !== false &&
                        !r.upstream_delisted,
                    );
                    const status =
                      m.status ??
                      (activeRoutes.length === 0
                        ? "no_route"
                        : !m.pricing_ready
                          ? "pending_pricing"
                          : !m.enabled
                            ? "disabled"
                            : "active");
                    const canToggle =
                      status === "active" || status === "disabled";
                    const switchBlockedHint =
                      status === "no_route"
                        ? "请先绑定有效渠道与密钥"
                        : status === "pending_pricing"
                          ? "请先在路由与定价中配置积分单价"
                          : "";
                    const statusVariant =
                      status === "active"
                        ? "default"
                        : status === "no_route"
                          ? "destructive"
                          : "secondary";
                    return (
                      <TableRow key={m.id || m.code || mIdx}>
                        <TableCell>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 font-medium">
                              <ProviderLogo
                                iconOnly
                                adapterKey={modelBrand(
                                  m.code,
                                  m.icon || activeRoutes[0]?.channel_preset_id,
                                )}
                              />
                              <span>{m.name}</span>
                            </div>
                            <code className="text-xs text-muted-foreground">
                              {m.code}
                            </code>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {m.capability
                              ? (capabilityLabels[m.capability] ?? m.capability)
                              : "—"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1.5">
                            {activeRoutes.length === 0 ? (
                              <span className="text-xs text-muted-foreground">
                                无可用渠道
                              </span>
                            ) : (
                              activeRoutes.map((rt) => (
                                <Badge
                                  key={rt.id}
                                  variant={
                                    rt.priority === 0 ? "secondary" : "outline"
                                  }
                                  className="gap-1.5 border border-border/60 font-normal text-[11px]"
                                >
                                  <ProviderLogo
                                    iconOnly
                                    className="size-3.5 shrink-0"
                                    adapterKey={rt.channel_preset_id}
                                  />
                                  <span>{rt.channel_name || "渠道"}</span>
                                  <span className="text-muted-foreground tabular-nums">
                                    P{rt.priority ?? 0}
                                  </span>
                                </Badge>
                              ))
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            <TariffPriceDisplay
                              mode={m.pricing_mode}
                              tariff={m.sale_tariff}
                              fallback={
                                m.credit_summary ||
                                (m.pricing_mode
                                  ? (pricingModeLabels[m.pricing_mode] ??
                                    m.pricing_mode)
                                  : "待定价")
                              }
                            />
                          </span>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            {canToggle ? (
                              <Switch
                                checked={m.enabled}
                                onCheckedChange={(v) =>
                                  void toggleModelEnabled(m, v)
                                }
                                aria-label={`启用模型 ${m.name}`}
                              />
                            ) : (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="inline-flex">
                                    <Switch
                                      checked={false}
                                      disabled
                                      aria-label={`启用模型 ${m.name}（${switchBlockedHint}）`}
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {switchBlockedHint}
                                </TooltipContent>
                              </Tooltip>
                            )}
                            <Badge
                              variant={statusVariant}
                              className="text-[11px]"
                            >
                              {modelStatusLabels[status]}
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`路由与定价 · ${m.name}`}
                                  onClick={(event) => {
                                    modelTrigger.current = event.currentTarget;
                                    setEditingModel(m);
                                  }}
                                >
                                  <SlidersHorizontal />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>路由与定价</TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="text-muted-foreground hover:text-destructive"
                                  aria-label={`删除模型 · ${m.name}`}
                                  onClick={() => setDeletingModel(m)}
                                >
                                  <Trash2 />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>删除模型</TooltipContent>
                            </Tooltip>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {/* TAB 3: REQUEST LOG & ATTEMPT TRACE */}
      {entry === "requests" && (
        <>
          <PageActionToolbar
            label="请求记录工具栏"
            filters={
              <>
                <Input
                  value={reqIDQuery}
                  onChange={(e) => setReqIDQuery(e.target.value)}
                  placeholder="按请求 ID 精确查询"
                  className="w-64 max-w-xs"
                />
                <Input
                  value={reqModelFilter}
                  onChange={(e) => setReqModelFilter(e.target.value)}
                  placeholder="筛选模型 ID…"
                  className="w-44 max-w-48"
                />
                <Select
                  value={reqStateFilter}
                  onValueChange={setReqStateFilter}
                >
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">全部状态</SelectItem>
                      <SelectItem value="settled">已完成</SelectItem>
                      <SelectItem value="pending">处理中</SelectItem>
                      <SelectItem value="received">已收到回执</SelectItem>
                      <SelectItem value="released">已释放</SelectItem>
                      <SelectItem value="failed">失败</SelectItem>
                      <SelectItem value="unknown">待核对</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </>
            }
          >
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void requestsQuery.mutate();
                void requestSummaryQuery.mutate();
              }}
            >
              <RefreshCw data-icon="inline-start" />
              刷新
            </Button>
          </PageActionToolbar>

          {requestSummaryQuery.data && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Card size="sm">
                <CardHeader>
                  <CardDescription>总请求 / 成功率</CardDescription>
                  <CardTitle className="text-lg tabular-nums">
                    {requestSummaryQuery.data.total_requests} ·{" "}
                    {(requestSummaryQuery.data.success_rate * 100).toFixed(1)}%
                  </CardTitle>
                </CardHeader>
              </Card>
              <Card size="sm">
                <CardHeader>
                  <CardDescription>累计消耗积分</CardDescription>
                  <CardTitle className="text-lg tabular-nums">
                    {requestSummaryQuery.data.total_charged_credits} 积分
                  </CardTitle>
                </CardHeader>
              </Card>
              <Card size="sm">
                <CardHeader>
                  <CardDescription>平台收入 / 采购成本</CardDescription>
                  <CardTitle className="text-lg tabular-nums">
                    ¥{(requestSummaryQuery.data.total_sale_micros / 1e6).toFixed(2)}{" "}
                    / ¥
                    {(requestSummaryQuery.data.total_purchase_micros / 1e6).toFixed(2)}
                  </CardTitle>
                </CardHeader>
              </Card>
              <Card size="sm">
                <CardHeader>
                  <CardDescription>净毛利 / 平均耗时</CardDescription>
                  <CardTitle className="text-lg tabular-nums">
                    ¥{(requestSummaryQuery.data.total_margin_micros / 1e6).toFixed(2)}{" "}
                    · {requestSummaryQuery.data.avg_latency_ms} ms
                  </CardTitle>
                </CardHeader>
              </Card>
            </div>
          )}

          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>模型</TableHead>
                  <TableHead>来源</TableHead>
                  <TableHead>命中渠道</TableHead>
                  <TableHead>尝试</TableHead>
                  <TableHead>耗时</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">详情</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requestsQuery.isLoading ? (
                  <TableRow>
                    <TableCell
                      colSpan={8}
                      className="py-12 text-center text-muted-foreground"
                    >
                      正在加载请求记录…
                    </TableCell>
                  </TableRow>
                ) : requests.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={8}
                      className="py-12 text-center text-muted-foreground"
                    >
                      暂无调用记录
                    </TableCell>
                  </TableRow>
                ) : (
                  requests.map((row, rIdx) => (
                    <TableRow key={row.id || rIdx}>
                      <TableCell className="text-xs whitespace-nowrap">
                        {formatTime(row.created_at ?? "")}
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-2">
                          <ProviderLogo
                            iconOnly
                            adapterKey={modelBrand(row.model_code)}
                          />
                          <code className="text-xs">{row.model_code}</code>
                        </span>
                      </TableCell>
                      <TableCell className="text-xs">
                        {row.origin
                          ? (originLabels[row.origin] ?? row.origin)
                          : "—"}
                      </TableCell>
                      <TableCell className="text-xs">
                        {row.channels || "—"}
                      </TableCell>
                      <TableCell className="text-xs">
                        {row.attempt_count}
                      </TableCell>
                      <TableCell className="text-xs">
                        {row.total_latency_ms} ms
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            row.state === "settled"
                              ? "default"
                              : row.state === "failed" ||
                                  row.state === "unknown"
                                ? "destructive"
                                : "secondary"
                          }
                          className="text-[11px]"
                        >
                          {row.state
                            ? (stateLabels[row.state] ?? row.state)
                            : "—"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={detailLoading || !row.id}
                          onClick={(event) => {
                            requestTrigger.current = event.currentTarget;
                            if (row.id) void openRequestDetail(row.id);
                          }}
                        >
                          <Eye data-icon="inline-start" />
                          查看链路
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {/* Dialogs & Sheets */}
      {editorOpen && (
        <ChannelEditorDialog
          open={editorOpen}
          presets={presets}
          initialChannel={editingChannel}
          onOpenChange={setEditorOpen}
          onSaved={refreshAll}
        />
      )}

      <CredentialManagerDialog
        channel={credChannel}
        open={Boolean(credChannel)}
        onOpenChange={(v) => {
          if (!v) setCredChannel(undefined);
        }}
        onChanged={async () => {
          const next = await channelsQuery.mutate();
          if (credChannel && next) {
            setCredChannel(next.find((c) => c.id === credChannel.id));
          }
        }}
      />

      <BillingConfigDialog
        key={`${billingConfigQuery.data?.usd_to_cny_rate ?? ""}-${billingConfigQuery.data?.default_sale_multiplier ?? ""}-${billingOpen}`}
        config={billingConfigQuery.data}
        open={billingOpen}
        onOpenChange={setBillingOpen}
        onSaved={async () => {
          await Promise.all([billingConfigQuery.mutate(), refreshAll()]);
        }}
      />

      <ModelRoutesSheet
        key={editingModel?.id}
        onCloseAutoFocus={(event) => {
          if (modelTrigger.current?.isConnected) {
            event.preventDefault();
            modelTrigger.current.focus();
          }
        }}
        model={
          (models.find((item) => item.id === editingModel?.id) ??
            editingModel) as GatewayLogicalModel | undefined
        }
        channels={channels}
        billingConfig={billingConfigQuery.data}
        onOpenBillingConfig={() => setBillingOpen(true)}
        onManageChannelCredentials={(ch) => setCredChannel(ch)}
        onAddChannel={openAddChannel}
        open={Boolean(editingModel)}
        onOpenChange={(v) => {
          if (!v) setEditingModel(undefined);
        }}
        onSaved={refreshAll}
      />

      <AlertDialog
        open={Boolean(deletingModel)}
        onOpenChange={(v) => {
          if (!v) setDeletingModel(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认删除模型「{deletingModel?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              删除后会归档该统一模型并停用其路由，不影响历史调用记录与已结算积分账单。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmDeleteModel()}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(deletingChannel)}
        onOpenChange={(v) => {
          if (!v) setDeletingChannel(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认删除供应商「{deletingChannel?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              删除后会立即停用该供应商下的全部密钥与路由，不影响其他供应商的备用线路与历史账单。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmDeleteChannel()}>
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={Boolean(selectedRequest)}
        onOpenChange={(v) => {
          if (!v) setSelectedRequest(undefined);
        }}
      >
        <DialogContent
          className="flex max-h-[90dvh] min-h-0 flex-col overflow-hidden sm:max-w-2xl"
          onCloseAutoFocus={(event) => {
            if (requestTrigger.current?.isConnected) {
              event.preventDefault();
              requestTrigger.current.focus();
            }
          }}
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>请求链路详情</DialogTitle>
            <DialogDescription>
              <code className="text-xs">{selectedRequest?.id}</code>
            </DialogDescription>
          </DialogHeader>
          {selectedRequest && (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
              <div className="flex flex-col gap-4 wrap-anywhere">
                <Card size="sm" className="shrink-0">
                  <CardContent className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground">模型：</span>
                      <code>{selectedRequest.model_code}</code>
                    </div>
                    <div>
                      <span className="text-muted-foreground">状态：</span>
                      {selectedRequest.state
                        ? (stateLabels[selectedRequest.state] ??
                          selectedRequest.state)
                        : "—"}
                    </div>
                    <div className="tabular-nums">
                      <span className="text-muted-foreground">总耗时：</span>
                      {selectedRequest.total_latency_ms} ms
                    </div>
                    <RequestCredits request={selectedRequest} />
                  </CardContent>
                </Card>
                {selectedRequest.error_message && (
                  <Alert variant="destructive" className="shrink-0">
                    <AlertCircleIcon />
                    <AlertTitle>错误：{selectedRequest.error_code}</AlertTitle>
                    <AlertDescription className="break-all">
                      {selectedRequest.error_message}
                    </AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-col gap-2">
                  <div className="text-sm font-medium">上游尝试记录</div>
                  {(selectedRequest.attempts ?? []).map((att) => (
                    <Card key={att.id} size="sm" className="shrink-0">
                      <CardHeader>
                        <CardTitle className="text-xs">
                          #{att.attempt_no} · {att.channel_name || "未知渠道"}
                          {att.protocol ? ` (${att.protocol})` : ""}
                        </CardTitle>
                        <CardAction>
                          <Badge variant="outline">
                            {att.state
                              ? (stateLabels[att.state] ?? att.state)
                              : "—"}
                          </Badge>
                        </CardAction>
                      </CardHeader>
                      <CardContent className="flex flex-col gap-1.5 text-xs">
                        <div className="text-muted-foreground tabular-nums">
                          上游模型：<code>{att.resolved_upstream_model}</code> ·
                          耗时 {att.latency_ms} ms
                          {(att.ttft_ms ?? 0) > 0
                            ? ` · 首字 ${att.ttft_ms} ms`
                            : ""}
                        </div>
                        <AttemptUsage
                          attempt={att}
                          capability={selectedRequest.capability}
                        />
                        {att.failure_message && (
                          <div className="break-all text-destructive">
                            {att.failure_code}: {att.failure_message}
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
