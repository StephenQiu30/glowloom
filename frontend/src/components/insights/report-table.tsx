"use client";

import type { ReactNode } from "react";
import { ListPagination } from "@/components/layout/list-pagination";
import { PAGE_SIZE_OPTIONS } from "@/lib/pagination";
import {
  DataTable,
  type DataTableColumn,
} from "@/components/layout/data-table";
import { useCompactTable } from "@/components/governance/use-compact-table";
import { RecordPopover } from "@/components/insights/record-popover";
import { useListPage } from "@/components/layout/use-list-page";

export function ReportTable({
  heads,
  rows,
  empty = "所选范围内暂无记录",
  paginated = false,
  primary,
  label = heads.join("、"),
}: {
  heads: string[];
  rows: ReactNode[][];
  empty?: string;
  paginated?: boolean;
  primary?: string;
  label?: string;
}) {
  const data = rows.map((cells, id) => ({ id, cells }));
  const page = useListPage(data);
  const { ref, compact } = useCompactTable();
  const mainIndex = primary ? heads.indexOf(primary) : -1;
  const narrow = compact && heads.length > 3 && mainIndex > 0;
  const indexes = narrow ? [0, mainIndex] : heads.map((_, index) => index);
  const columns: DataTableColumn<(typeof data)[number]>[] = indexes.map(
    (index) => ({
      id: String(index),
      header: heads[index],
      meta: { headClassName: "whitespace-normal" },
      cell: ({ row }) => row.original.cells[index],
    }),
  );
  if (narrow) {
    columns.push({
      id: "detail",
      header: "详情",
      meta: { align: "right", headClassName: "w-12" },
      cell: ({
        row: {
          original: { cells, id },
        },
      }) => (
        <RecordPopover
          label={`查看第 ${id + 1} 行明细`}
          fields={heads.map((name, index) => [name, cells[index]])}
        />
      ),
    });
  }
  return (
    <div
      ref={ref}
      className="grid min-w-0 gap-3 [&_a]:wrap-anywhere [&_code]:wrap-anywhere"
    >
      <DataTable
        label={label}
        data={paginated ? data : page.rows}
        emptyTitle={empty}
        wrapCells
        columns={columns}
      />
      {!paginated && rows.length > PAGE_SIZE_OPTIONS[0] && (
        <ListPagination label={label + "分页"} {...page.pagination} />
      )}
    </div>
  );
}
