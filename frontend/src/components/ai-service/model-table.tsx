"use client";
import { ListPagination } from "@/components/layout/list-pagination";
import type { PageSize } from "@/lib/pagination";
import { useState } from "react";
import { SlidersHorizontal, Trash2 } from "lucide-react";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { SelectionBar } from "@/components/governance/admin-layout";
import { BatchDialog } from "@/components/governance/batch-dialog";
import {
  useBatchOperation,
  type BatchAction,
} from "@/components/governance/use-batch-operation";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { modelBrand, ProviderLogo } from "@/components/providers/provider-logo";
import {
  type GatewayLogicalModel as Model,
  deleteGatewayModel,
} from "@/api/gatewayAdmin";
import { updateAiGatewayModel } from "@/api/aiGateway";
import { toast } from "@/components/feedback/notification";
import { TariffPriceDisplay } from "./currency-price";
import {
  capabilityLabels,
  modelStatusLabels,
  pricingModeLabels,
} from "./gateway-labels";

function modelRow(m: Model) {
  const activeRoutes = m.active_routes ?? [];
  const status = m.status;
  const canToggle = m.can_toggle;
  const switchBlockedHint = m.toggle_blocked_reason;
  const statusVariant: "default" | "destructive" | "secondary" =
    status === "active"
      ? "default"
      : status === "no_route"
        ? "destructive"
        : "secondary";

  return {
    m,
    id: m.id,
    activeRoutes,
    status,
    canToggle,
    switchBlockedHint,
    statusVariant,
  };
}
type Row = ReturnType<typeof modelRow>;
const verbs = { enable: "启用", disable: "停用", remove: "删除" };
type Kind = keyof typeof verbs;
function skipReason({ m }: Row, kind: Kind) {
  if (kind === "remove") return;
  return kind === "enable" ? m.enable_skip_reason : m.disable_skip_reason;
}
function modelAction(kind: Kind): BatchAction<Row> {
  const verb = verbs[kind];
  return {
    title: "批量" + verb + "模型",
    simpleConfirmation: true,
    effect:
      kind === "remove"
        ? "将归档所选模型并停用其路由，历史调用和账单保留。"
        : kind === "disable"
          ? "停用后，用户将无法选择这些模型。"
          : "启用后，用户可以选择这些模型。",
    destructive: kind !== "enable",
    confirmLabel: (count) => verb + " " + count + " 个模型",
    label: ({ m }) => m.code || m.name || m.id!,
    prepare: async (row) => ({
      row,
      skip: skipReason(row, kind),
    }),
    execute: async ({ id }, _, signal) => {
      if (kind === "remove") await deleteGatewayModel(id, { signal });
      else
        await updateAiGatewayModel(
          { id },
          { enabled: kind === "enable" },
          { signal },
        );
      return { message: "已" + verb };
    },
  };
}
export function ModelTable({
  models,
  loading,
  failed,
  pagination,
  refresh,
  onEdit,
  onDelete,
  onToggle,
}: {
  models: Model[];
  failed: boolean;
  pagination: {
    total: number;
    current: number;
    pageSize: PageSize;
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: PageSize) => void;
  };
  loading: boolean;
  refresh: () => Promise<void>;
  onEdit: (model: Model, trigger: HTMLButtonElement) => void;
  onDelete: (model: Model) => void;
  onToggle: (model: Model, value: boolean) => Promise<void>;
}) {
  const rows = models.map(modelRow);
  const [selection, setSelection] = useState<Row[]>([]);
  const ids = new Set(selection.map((row) => row.id));
  const selected = rows.filter((row) => row.id && ids.has(row.id));
  if (selected.length !== selection.length) setSelection(selected);
  const batch = useBatchOperation<Row>((succeeded) => {
    const done = new Set(succeeded);
    setSelection((prev) => prev.filter((row) => !done.has(row.id!)));
    void refresh().catch(() => toast.error("刷新失败，请重新加载模型列表。"));
  });
  const locked = failed || loading || batch.busy || batch.unresolved;
  const columns: DataTableColumn<Row>[] = [
    {
      id: "model",
      header: "模型",
      cell: ({
        row: {
          original: { m, activeRoutes },
        },
      }) => (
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
          <code
            className="block max-w-sm truncate text-xs text-muted-foreground"
            title={m.code}
          >
            {m.code}
          </code>
        </div>
      ),
    },
    {
      id: "capability",
      header: "能力",
      cell: ({
        row: {
          original: { m },
        },
      }) => (
        <Badge variant="outline">
          {m.capability
            ? (capabilityLabels[m.capability] ?? m.capability)
            : "—"}
        </Badge>
      ),
    },
    {
      id: "routes",
      header: "路由渠道",
      cell: ({
        row: {
          original: { activeRoutes },
        },
      }) => (
        <div className="flex flex-wrap gap-1.5">
          {activeRoutes.length === 0 ? (
            <span className="text-xs text-muted-foreground">无可用渠道</span>
          ) : (
            activeRoutes.map((rt) => (
              <Badge
                key={rt.id}
                variant={rt.priority === 0 ? "secondary" : "outline"}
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
      ),
    },
    {
      id: "price",
      header: "基准单价",
      cell: ({
        row: {
          original: { m },
        },
      }) => (
        <span className="text-xs text-muted-foreground tabular-nums">
          <TariffPriceDisplay
            mode={m.pricing_mode}
            tariff={m.sale_tariff}
            fallback={
              m.credit_summary ||
              (m.pricing_mode
                ? (pricingModeLabels[m.pricing_mode] ?? m.pricing_mode)
                : "待定价")
            }
          />
        </span>
      ),
    },
    {
      id: "status",
      header: "状态",
      cell: ({
        row: {
          original: { m, status, statusVariant, canToggle, switchBlockedHint },
        },
      }) => (
        <div className="flex items-center gap-2">
          {canToggle ? (
            <Switch
              disabled={locked || !m.id}
              checked={m.enabled}
              onCheckedChange={(v) => void onToggle(m, v)}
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
              <TooltipContent>{switchBlockedHint}</TooltipContent>
            </Tooltip>
          )}
          <Badge variant={statusVariant}>
            {status ? modelStatusLabels[status] : "—"}
          </Badge>
        </div>
      ),
    },
    {
      id: "actions",
      header: "操作",
      meta: { align: "right" },
      cell: ({
        row: {
          original: { m },
        },
      }) => (
        <div className="inline-flex items-center justify-end gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                disabled={locked || !m.id}
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`路由与定价 · ${m.name}`}
                onClick={(event) => {
                  onEdit(m, event.currentTarget);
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
                disabled={locked || !m.id}
                type="button"
                variant="ghost"
                size="icon"

                aria-label={`删除模型 · ${m.name}`}
                onClick={() => onDelete(m)}
              >
                <Trash2 />
              </Button>
            </TooltipTrigger>
            <TooltipContent>删除模型</TooltipContent>
          </Tooltip>
        </div>
      ),
    },
  ];
  return (
    <>
      <SelectionBar
        count={selected.length}
        total={rows.length}
        disabled={locked}
        onClear={() => setSelection([])}
      >
        <ButtonGroup aria-label="批量操作模型">
          {(["enable", "disable", "remove"] as const).map((kind) => (
            <Button
              key={kind}
              size="sm"
              variant={kind === "remove" ? "destructive" : "outline"}
              disabled={
                locked || !selected.some((row) => !skipReason(row, kind))
              }
              onClick={() => void batch.prepare(selected, modelAction(kind))}
            >
              {verbs[kind]}
            </Button>
          ))}
        </ButtonGroup>
      </SelectionBar>
      <DataTable
        label="模型与路由"
        data={rows}
        columns={columns}
        loading={loading}
        getRowId={(row) => row.id || row.m.code!}
        emptyTitle={failed ? "模型加载失败，请刷新重试" : "暂无匹配模型"}
        selection={{
          selected,
          onChange: setSelection,
          canSelect: (row) => Boolean(row.id),
          disabled: locked,
          pageLabel: "全选当前页",
          getLabel: (row) => row.m.code || row.m.name || row.id!,
        }}
      />
      <ListPagination
        label="模型分页"
        {...pagination}
        disabled={locked}
        pending={loading}
      />
      <BatchDialog key={batch.generation} batch={batch} />
    </>
  );
}
