"use client";
import { Typeset } from "@/components/ui/typeset";
import { ListPagination } from "@/components/layout/list-pagination";
import type { PageSize } from "@/lib/pagination";
import { useState, type ReactNode } from "react";
import { Power, PowerOff, SlidersHorizontal, Trash2 } from "lucide-react";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { useIsMobile } from "@/hooks/use-mobile";
import type { BatchPage } from "@/components/governance/batch-request";
import { SelectionBar } from "@/components/governance/admin-layout";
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
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Label } from "@/components/ui/label";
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
  batchDeleteGatewayModels,
  deleteGatewayModel,
  setGatewayModelsEnabled,
} from "./gateway-admin";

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
const verbs = { enable: "启用", disable: "停用" };
type Kind = keyof typeof verbs;
function skipReason({ m }: Row, kind: Kind) {
  return kind === "enable" ? m.enable_skip_reason : m.disable_skip_reason;
}
const effects = {
  enable: "启用后，用户可以选择这些模型。",
  disable: "停用后，用户将无法选择这些模型。",
  remove:
    "删除后会归档所选模型并停用其路由，不影响历史调用记录与已结算积分账单。",
};
export function ModelTable({
  capabilityFilter,
  compact,
  models,
  loading,
  failed,
  pagination,
  batchPage,
  onEdit,
  onToggle,
}: {
  models: Model[];
  capabilityFilter?: ReactNode;
  compact?: boolean;
  failed: boolean;
  pagination: {
    total: number;
    current: number;
    pageSize: PageSize;
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: PageSize) => void;
  };
  loading: boolean;
  batchPage: BatchPage<API.GatewayModelPage, API.listAiGatewayModelsParams>;
  onEdit: (model: Model, trigger: HTMLButtonElement) => void;
  onToggle: (model: Model, value: boolean) => Promise<void>;
}) {
  const mobile = useIsMobile();
  const rows = models.map(modelRow);
  const [selection, setSelection] = useState<Row[]>([]);
  const ids = new Set(selection.map((row) => row.id));
  const selected = rows.filter((row) => row.id && ids.has(row.id));
  if (selected.length !== selection.length) setSelection(selected);
  const [pending, setPending] = useState<{
    kind: Kind | "remove";
    targets: Row[];
  }>();
  const [saving, setSaving] = useState(false);
  const locked = failed || loading || saving;
  const verb =
    pending?.kind === "remove" ? "删除" : pending && verbs[pending.kind];
  const count = pending?.targets.length ?? 0;
  const singleDelete = pending?.kind === "remove" && count === 1;
  async function confirm() {
    if (!pending || saving) return;
    const targets = pending.targets.map((row) => row.id!);
    setSaving(true);
    try {
      const { params, apply } = batchPage;
      const updated =
        pending.kind !== "remove"
          ? await setGatewayModelsEnabled(
              targets,
              pending.kind === "enable",
              params,
            )
          : singleDelete
            ? await deleteGatewayModel(targets[0], params)
            : await batchDeleteGatewayModels(targets, params);
      apply(updated);
      setPending(undefined);
      setSelection((prev) => prev.filter((row) => !targets.includes(row.id!)));
      toast.success(`已${verb} ${count} 个模型`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `${verb}失败`);
    } finally {
      setSaving(false);
    }
  }
  function renderStatus({
    m,
    status,
    statusVariant,
    canToggle,
    switchBlockedHint,
  }: Row) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {canToggle ? (
          <Label className="justify-center max-md:size-11 pointer-coarse:size-11">
            <Switch
              disabled={locked || !m.id}
              checked={m.enabled}
              onCheckedChange={(v) => void onToggle(m, v)}
              aria-label={`启用模型 ${m.name}`}
            />
          </Label>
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
    );
  }

  const columns: DataTableColumn<Row>[] = [
    {
      id: "model",
      header: "模型",
      cell: ({ row: { original } }) => {
        const { m, activeRoutes } = original;
        return (
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-medium">
              <ProviderLogo
                iconOnly
                adapterKey={modelBrand(
                  m.code,
                  m.icon || activeRoutes[0]?.channel_preset_id,
                )}
              />
              <Typeset
                as="span"
                className="line-clamp-2 wrap-anywhere whitespace-normal"
                title={m.name}
              >
                {m.name}
              </Typeset>
            </div>
            <Typeset
              as="code"
              variant="caption"
              className="block max-w-sm truncate"
              title={m.code}
            >
              {m.code}
            </Typeset>
            {compact && m.capability && (
              <Typeset as="div" variant="caption" className="whitespace-normal">
                {capabilityLabels[m.capability] ?? m.capability} ·{" "}
                {activeRoutes.length} 条路由
              </Typeset>
            )}
            {compact && renderStatus(original)}
          </div>
        );
      },
    },
    {
      id: "capability",
      header: "能力",
      meta: { headClassName: "w-20", headerControl: capabilityFilter },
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
      meta: { headClassName: "w-36" },
      cell: ({
        row: {
          original: { activeRoutes },
        },
      }) => (
        <div className="flex flex-wrap gap-1.5">
          {activeRoutes.length === 0 ? (
            <Typeset as="span" variant="caption">
              无可用渠道
            </Typeset>
          ) : (
            activeRoutes.map((rt) => (
              <Badge
                key={rt.id}
                className="max-w-full"
                variant={rt.priority === 0 ? "secondary" : "outline"}
              >
                <ProviderLogo
                  iconOnly
                  className="size-3.5 shrink-0"
                  adapterKey={rt.channel_preset_id}
                />
                <Typeset as="span" className="truncate" title={rt.channel_name}>
                  {rt.channel_name || "渠道"}
                </Typeset>
                <Typeset
                  as="span"
                  className="text-muted-foreground tabular-nums"
                >
                  P{rt.priority ?? 0}
                </Typeset>
              </Badge>
            ))
          )}
        </div>
      ),
    },
    {
      id: "price",
      header: "原价 × 倍率",
      meta: { cellClassName: "wrap-anywhere whitespace-normal" },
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
      meta: { headClassName: "w-28" },
      cell: ({ row }) => renderStatus(row.original),
    },
    {
      id: "actions",
      header: "操作",
      meta: { align: "right", headClassName: "w-24 pointer-coarse:w-28" },
      cell: ({
        row: {
          original: { m },
        },
      }) => (
        <div className="inline-flex items-center justify-end gap-1 max-md:gap-0">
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
                onClick={() =>
                  setPending({ kind: "remove", targets: [modelRow(m)] })
                }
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
        inToolbar={mobile}
        count={selected.length}
        total={rows.length}
        disabled={locked}
        onClear={() => setSelection([])}
      >
        <ButtonGroup aria-label="批量操作模型">
          {(["enable", "disable"] as const).map((kind) => (
            <Button
              key={kind}
              variant="outline"
              disabled={
                locked || !selected.some((row) => !skipReason(row, kind))
              }
              onClick={() =>
                setPending({
                  kind,
                  targets: selected.filter((row) => !skipReason(row, kind)),
                })
              }
            >
              {kind === "enable" ? (
                <Power data-icon="inline-start" aria-hidden="true" />
              ) : (
                <PowerOff data-icon="inline-start" aria-hidden="true" />
              )}
              {verbs[kind]}
            </Button>
          ))}
          <Button
            variant="destructive"
            disabled={locked}
            onClick={() => setPending({ kind: "remove", targets: selected })}
          >
            <Trash2 data-icon="inline-start" aria-hidden="true" />
            删除
          </Button>
        </ButtonGroup>
      </SelectionBar>
      <DataTable
        label="模型与路由"
        fixed
        columnVisibility={{
          status: !compact,
          capability: !compact,
          routes: !compact,
          price: !compact,
        }}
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
      <AlertDialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open && !saving) setPending(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {singleDelete
                ? `确认删除模型「${pending.targets[0].m.name}」？`
                : `确认${verb} ${count} 个模型？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending && effects[pending.kind]}
              {pending && pending.kind !== "remove" && count < selected.length
                ? `其余 ${selected.length - count} 个模型保持不变。`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {singleDelete ? "确认删除" : `${verb} ${count} 个模型`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
