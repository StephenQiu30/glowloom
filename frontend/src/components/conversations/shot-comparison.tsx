import type { ReactNode } from "react";
import { List, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TableShot } from "./storyboard-table";

const fields = [
  ["clip", "片段"],
  ["duration", "时长"],
  ["framing", "景别"],
  ["angle", "摄影角度"],
  ["movement", "运镜"],
  ["picture", "画面"],
] as const;

export function ShotComparison({
  shots,
  label,
  number,
}: {
  shots: TableShot[];
  label: (shot: TableShot) => string;
  number: (shot: TableShot, index: number) => ReactNode;
}) {
  const visible = fields.filter(([key]) => shots.some((shot) => shot[key]));
  const extra = [
    ...new Set(shots.flatMap((shot) => shot.details.map(([name]) => name))),
  ];
  return (
    <div className="thin-scrollbar max-h-[55dvh] overflow-auto border-t [&>[data-slot=table-container]]:overflow-visible">
      <Table aria-label="分镜对照" className="border-separate border-spacing-0">
        <TableHeader className="sticky top-0 z-20 bg-muted">
          <TableRow>
            <TableHead
              scope="col"
              className="sticky left-0 bg-muted text-center text-xs"
            >
              镜号
            </TableHead>
            {[...visible.map(([, name]) => name), ...extra].map((name, i) => (
              <TableHead
                scope="col"
                key={i}
                className="max-w-44 text-xs wrap-anywhere whitespace-normal"
              >
                {name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shots.map((shot, index) => (
            <TableRow
              key={label(shot)}
              className="group focus-within:bg-muted/50"
            >
              <TableCell className="sticky left-0 z-10 border-r border-b bg-card p-1 text-center">
                {number(shot, index)}
              </TableCell>
              {visible.map(([key]) => (
                <TableCell
                  key={key}
                  className={
                    key === "picture"
                      ? "min-w-56 border-b wrap-anywhere whitespace-pre-line"
                      : "min-w-16 border-b text-xs wrap-anywhere whitespace-pre-line text-muted-foreground"
                  }
                >
                  {shot[key] || "—"}
                </TableCell>
              ))}
              {extra.map((name) => (
                <TableCell
                  key={name}
                  className="min-w-28 border-b text-xs leading-5 wrap-anywhere whitespace-pre-line"
                >
                  {shot.details
                    .filter(([key]) => key === name)
                    .map(([, v]) => v)
                    .join("\n") || "—"}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function ShotViewToggle({
  comparing,
  onToggle,
}: {
  comparing: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="gap-1 px-2 text-xs text-muted-foreground pointer-coarse:min-h-11"
      aria-label={comparing ? "列表视图" : "表格视图"}
      onClick={onToggle}
    >
      {comparing ? <List aria-hidden /> : <Table2 aria-hidden />}
      {comparing ? "列表" : "表格"}
    </Button>
  );
}
