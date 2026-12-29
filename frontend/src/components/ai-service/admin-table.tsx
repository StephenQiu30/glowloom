"use client";

import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { cn } from "cn";
import { useRef, useState, type ReactNode, type SetStateAction } from "react";
import { QueryBar, ChoiceFilter } from "@/components/governance/query-controls";
import { SelectionBar } from "@/components/governance/admin-layout";
import { RequestError } from "@/lib/request";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ItemContent, ItemGroup } from "@/components/ui/item";
import {
  AlertDialog,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";

import { Copy, Trash2 } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { DataTable } from "@/components/layout/data-table";
import { ListPagination } from "@/components/layout/list-pagination";
import { useListPage } from "@/components/layout/use-list-page";
import { AiServiceAction } from "./admin-action";
import { Toolbar } from "@/components/ui/toolbar";
import { ButtonGroup } from "@/components/ui/button-group";

export type AiServiceTableRow = {
  id: string;
  label: string;
  deleteID?: string;
  terms?: string[];
  status?: string;
  cells: ReactNode[];
};

export function AiServiceTable<Row extends AiServiceTableRow>({
  label,
  columns,
  rows,
  empty,
  onDelete,
  externalFilterKey,
  toolbarActions,
  inlineActions = false,
  filters,
  renderResults,
}: {
  label: string;
  columns: string[];
  rows: Row[];
  empty: string;
  onDelete?: (ids: string[]) => Promise<void>;
  externalFilterKey?: string;
  toolbarActions?: ReactNode;
  inlineActions?: boolean;
  filters?: ReactNode;
  renderResults?: (
    rows: Row[],
    selection: {
      selected: Row[];
      onChange: (update: SetStateAction<Row[]>) => void;
    },
  ) => ReactNode;
}) {
  const [filter, setFilter] = useState<Record<string, string>>({});
  const statuses = [
    ...new Set(rows.flatMap((row) => (row.status ? [row.status] : []))),
  ];
  const keyword = filter.keyword?.toLowerCase();
  const matching = rows.filter(
    (row) =>
      (!filter.status || row.status === filter.status) &&
      (!keyword ||
        [row.label, row.id, ...(row.terms ?? [])].some((value) =>
          value.toLowerCase().includes(keyword),
        )),
  );
  const [targets, setTargets] = useState<Row[]>([]);
  const [deleting, setDeleting] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const { rows: visible, pagination, resetPage } = useListPage(matching);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [filterKey, setFilterKey] = useState(externalFilterKey);
  const filterChanged = filterKey !== externalFilterKey;
  if (filterChanged) {
    setFilterKey(externalFilterKey);
    resetPage();
    setSelectedIds(new Set());
  }
  const selected = rows.filter((row) => selectedIds.has(row.id));
  if (!filterChanged && selected.length !== selectedIds.size) {
    setSelectedIds(new Set(selected.map((row) => row.id)));
  }
  function updateSelection(update: SetStateAction<Row[]>) {
    setSelectedIds((previous) => {
      const pageSelection = visible.filter((row) => previous.has(row.id));
      const nextPage =
        typeof update === "function" ? update(pageSelection) : update;
      const next = new Set(previous);
      visible.forEach((row) => next.delete(row.id));
      nextPage.forEach((row) => next.add(row.id));
      return next;
    });
  }

  async function copySelected() {
    try {
      await navigator.clipboard.writeText(
        selected.map((row) => row.label).join("\n"),
      );
      toast.success(`已复制 ${selected.length} 项`);
    } catch {
      toast.error("无法复制，请检查浏览器剪贴板权限。");
    }
  }

  function confirmDelete(rows: Row[]) {
    setError("");
    setTargets(rows);
  }

  async function remove() {
    if (!onDelete || pending.current || !targets.length) return;
    const ids = targets.flatMap((row) => (row.deleteID ? [row.deleteID] : []));
    if (ids.length !== targets.length) return;
    pending.current = true;
    setDeleting(true);
    setError("");
    try {
      await onDelete(ids);
      setSelectedIds((previous) => {
        const next = new Set(previous);
        targets.forEach((row) => next.delete(row.id));
        return next;
      });
      setTargets([]);
      toast.success(`已删除 ${ids.length} 个渠道`);
    } catch (cause) {
      setError(
        cause instanceof RequestError &&
          cause.code === "route_verification_in_progress"
          ? "所选渠道正在验证，请在验证结束后再删除。"
          : cause instanceof RequestError && cause.status === 403
            ? "当前账号没有删除权限。"
            : "删除未完成，请刷新渠道列表后重试。",
      );
    } finally {
      pending.current = false;
      setDeleting(false);
    }
  }

  const actions =
    selected.length > 0 ? (
      <SelectionBar
        inToolbar
        count={selected.length}
        disabled={deleting}
        onClear={() => setSelectedIds(new Set())}
      >
        <AiServiceAction
          label="复制所选条目"
          icon={Copy}
          onClick={copySelected}
        />
        {onDelete && (
          <AiServiceAction
            label="删除所选渠道"
            icon={Trash2}
            variant="destructive"
            disabled={deleting || selected.some((row) => !row.deleteID)}
            onClick={() => confirmDelete(selected)}
          />
        )}
      </SelectionBar>
    ) : null;

  function apply(next: Record<string, string>) {
    setFilter(
      Object.fromEntries(Object.entries(next).filter(([, value]) => value)),
    );
    resetPage();
    setSelectedIds(new Set());
  }
  const statusFilter =
    externalFilterKey === undefined &&
    (statuses.length > 0 || filter.status) ? (
      <ChoiceFilter
        label="状态"
        compact
        value={filter.status}
        options={[
          ["", "全部状态"],
          ...statuses.map((status) => [status, status] as const),
        ]}
        onChange={(status) => apply({ ...filter, status })}
      />
    ) : null;
  const statusInHeader = !renderResults && columns.includes("状态");
  return (
    <ItemGroup role="group" className="min-w-0 gap-3">
      <PageActionToolbar
        label={`${label}工具栏`}
        filters={
          externalFilterKey === undefined ? (
            <QueryBar
              label={label + "筛选"}
              search={{
                label: "关键词",
                value: filter.keyword,
                onApply: (keyword) => apply({ ...filter, keyword }),
              }}
              onReset={Object.keys(filter).length ? () => apply({}) : undefined}
            >
              {!statusInHeader && statusFilter}
            </QueryBar>
          ) : filters ? (
            filters
          ) : null
        }
      >
        {actions ||
          (toolbarActions && (
            <Toolbar
              data-toolbar-default
              className={cn("flex-wrap gap-1", !inlineActions && "ml-auto")}
            >
              {toolbarActions}
            </Toolbar>
          ))}
      </PageActionToolbar>
      {renderResults ? (
        renderResults(visible, { selected, onChange: updateSelection })
      ) : (
        <DataTable<Row>
          label={label}
          data={visible}
          emptyTitle={Object.keys(filter).length ? "没有符合条件的记录" : empty}
          columns={columns.map((title, index) => ({
            id: title,
            meta: {
              headerControl: title === "状态" ? statusFilter : undefined,
              cellClassName: title === "状态" ? "whitespace-nowrap" : undefined,
            },
            header: () =>
              title === "操作" ? (
                <ItemContent className="items-end">{title}</ItemContent>
              ) : (
                title
              ),
            cell: ({ row }) =>
              title === "操作" ? (
                <ButtonGroup className="ml-auto" aria-label="条目操作">
                  {row.original.cells[index]}
                  {onDelete && row.original.deleteID && (
                    <AiServiceAction
                      label={`删除渠道 ${row.original.label}`}
                      icon={Trash2}
                      onClick={() => confirmDelete([row.original])}
                    />
                  )}
                </ButtonGroup>
              ) : (
                <ItemContent
                  className={
                    title === "状态"
                      ? undefined
                      : "wrap-anywhere whitespace-normal"
                  }
                >
                  {row.original.cells[index]}
                </ItemContent>
              ),
          }))}
          selection={{
            selected,
            pageLabel: `全选本页${label}`,
            getLabel: (row) => row.label,
            onChange: updateSelection,
          }}
        />
      )}
      {targets.length > 0 && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !pending.current) setTargets([]);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {targets.length === 1
                  ? `删除渠道「${targets[0].label}」？`
                  : `删除选中的 ${targets.length} 个渠道？`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                删除后停止接收新请求，历史账单和已发出的请求仍可查询。
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error && (
              <FeedbackToast message={error} onDismiss={() => setError("")} />
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={deleting}
                onClick={(event) => {
                  event.preventDefault();
                  void remove();
                }}
              >
                确认删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      <ListPagination label={label + "分页"} {...pagination} />
    </ItemGroup>
  );
}
