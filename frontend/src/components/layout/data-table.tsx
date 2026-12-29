"use client";

import {
  columnVisibilityFeature,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
} from "@tanstack/react-table";
import type {
  ComponentProps,
  Dispatch,
  SetStateAction,
  ReactNode,
} from "react";
import { cn } from "cn";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { ContentState } from "@/components/layout/content-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

// Only render the current page supplied by the caller.
const features = tableFeatures({
  columnVisibilityFeature,
  rowSelectionFeature,
});
type ColumnLayout = {
  headerControl?: ReactNode;
  sort?: "ascending" | "descending";
  align?: "right";
  hideOnMobile?: boolean;
  headClassName?: string;
  cellClassName?: string;
};
export type DataTableColumn<TData extends RowData> = ColumnDef<
  typeof features,
  TData
> & { meta?: ColumnLayout };

type Props<TData extends RowData> = {
  columns: DataTableColumn<TData>[];
  data: TData[];
  label: string;
  getRowId?: (row: TData) => string;
  loading?: boolean;
  wrapCells?: boolean;
  fixed?: boolean;
  columnVisibility?: Record<string, boolean>;
  emptyTitle?: string | null;
  selection?: {
    selected: TData[];
    onChange: Dispatch<SetStateAction<TData[]>>;
    getLabel: (row: TData) => string;
    pageLabel: string;
    canSelect?: (row: TData) => boolean;
    disabled?: boolean;
  };
};

function columnClass(meta: unknown, part: "head" | "cell") {
  const layout = meta as ColumnLayout | undefined;
  return cn(
    layout?.align === "right" && "text-right",
    layout?.hideOnMobile && "hidden md:table-cell",
    part === "head" ? layout?.headClassName : layout?.cellClassName,
  );
}

export const selectionColumnLayout = {
  headClassName: "w-10 max-md:w-11 pointer-coarse:w-11 pr-0",
  cellClassName: "pr-0",
};

export function TableSelectionCheckbox(props: ComponentProps<typeof Checkbox>) {
  return (
    <Label className="flex size-8 items-center justify-center max-md:size-11 pointer-coarse:size-11">
      <Checkbox {...props} />
    </Label>
  );
}

export function DataTable<TData extends RowData>({
  columns,
  data,
  label,
  getRowId = (row) => String((row as { id: string | number }).id),
  loading = false,
  wrapCells = false,
  fixed = false,
  columnVisibility,
  emptyTitle = "暂无记录",
  selection,
}: Props<TData>) {
  const selectionDisabled = loading || selection?.disabled;
  const tableColumns: DataTableColumn<TData>[] = selection
    ? [
        {
          id: "selection",
          enableHiding: false,
          meta: selectionColumnLayout,
          header: ({ table }) => (
            <TableSelectionCheckbox
              aria-label={selection.pageLabel}
              disabled={
                selectionDisabled ||
                !table.getRowModel().rows.some((row) => row.getCanSelect())
              }
              checked={
                table.getIsAllPageRowsSelected() ||
                (table.getIsSomePageRowsSelected() && "indeterminate")
              }
              onCheckedChange={(checked) =>
                table.toggleAllPageRowsSelected(checked === true)
              }
            />
          ),
          cell: ({ row }) => (
            <TableSelectionCheckbox
              aria-label={`选择 ${selection.getLabel(row.original)}`}
              checked={row.getIsSelected()}
              disabled={!row.getCanSelect()}
              onCheckedChange={(checked) =>
                row.toggleSelected(checked === true)
              }
            />
          ),
        },
        ...columns,
      ]
    : columns;
  const table = useTable({
    features,
    data,
    columns: tableColumns,
    getRowId,
    enableRowSelection:
      Boolean(selection) &&
      !selectionDisabled &&
      ((row) => selection?.canSelect?.(row.original) ?? true),
    state: {
      columnVisibility,
      rowSelection: Object.fromEntries(
        selection?.selected.map((row) => [getRowId(row), true]) ?? [],
      ),
    },
    onRowSelectionChange: (updater) =>
      selection?.onChange((previous) => {
        const previousState = Object.fromEntries(
          previous.map((row) => [getRowId(row), true as const]),
        );
        const nextState =
          typeof updater === "function" ? updater(previousState) : updater;
        const snapshots = new Map(previous.map((row) => [getRowId(row), row]));
        // Keep the revision captured when selected, even after a background read.
        return data
          .filter((row) => nextState[getRowId(row)])
          .map((row) => snapshots.get(getRowId(row)) ?? row);
      }),
  });

  const rows = table.getRowModel().rows;

  return (
    <div
      data-slot="data-table"
      className="w-full max-w-full min-w-0 [contain:inline-size]"
      aria-busy={loading}
    >
      <Table aria-label={label} className={fixed ? "table-fixed" : undefined}>
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead
                  key={header.id}
                  scope="col"
                  aria-sort={
                    (header.column.columnDef.meta as ColumnLayout | undefined)
                      ?.sort
                  }
                  className={cn(
                    "first:pl-0 last:pr-0",
                    columnClass(header.column.columnDef.meta, "head"),
                  )}
                >
                  {header.isPlaceholder
                    ? null
                    : ((
                        header.column.columnDef.meta as ColumnLayout | undefined
                      )?.headerControl ?? <table.FlexRender header={header} />)}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {loading
            ? [0, 1, 2, 3, 4].map((rowIndex) => (
                <TableRow key={`skeleton-${rowIndex}`} aria-hidden="true">
                  {table.getVisibleLeafColumns().map((column, colIndex) => {
                    const widths = [
                      "w-4/5",
                      "w-2/3",
                      "w-3/4",
                      "w-1/2",
                      "w-3/5",
                    ];
                    return (
                      <TableCell
                        key={column.id}
                        className={cn(
                          "first:pl-0 last:pr-0",
                          columnClass(column.columnDef.meta, "cell"),
                        )}
                      >
                        {column.id === "selection" ? (
                          <div className="flex size-8 items-center justify-center max-md:size-11">
                            <Skeleton className="size-4 rounded-sm" />
                          </div>
                        ) : (
                          <Skeleton
                            className={cn(
                              "h-4",
                              widths[(rowIndex + colIndex) % widths.length],
                              (
                                column.columnDef.meta as
                                  ColumnLayout | undefined
                              )?.align === "right" && "ml-auto",
                            )}
                          />
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))
            : rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() ? "selected" : undefined}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn(
                        "first:pl-0 last:pr-0",
                        wrapCells && "max-w-64 wrap-anywhere whitespace-normal",
                        columnClass(cell.column.columnDef.meta, "cell"),
                      )}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
        </TableBody>
      </Table>
      {!loading && emptyTitle && rows.length === 0 ? (
        <ContentState title={emptyTitle} icon={null} className="min-h-0" />
      ) : null}
    </div>
  );
}
