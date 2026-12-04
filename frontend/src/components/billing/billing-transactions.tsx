import Link from "next/link";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ReceiptText,
} from "lucide-react";
import { ContentState } from "@/components/layout/content-state";
import { Badge } from "@/components/ui/badge";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ReactNode } from "react";
import { billingSections } from "./billing-sections";
import { payerLabel, presentMovement } from "./wallet-presentation";

export function BillingTransactions({
  wallet,
  preview = false,
  page = 1,
  onPrevious,
  onNext,
  sizeControl,
}: {
  wallet: API.WalletView;
  preview?: boolean;
  page?: number;
  onPrevious?: () => void;
  onNext?: () => void;
  sizeControl?: ReactNode;
}) {
  const entries = preview ? wallet.entries?.slice(0, 5) : wallet.entries;
  const title = preview ? "最近流水" : "账户变动记录";
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        <CardDescription>{payerLabel(wallet.payer)} · 北京时间</CardDescription>
        {preview && (
          <CardAction>
            <Button asChild size="sm" variant="ghost">
              <Link href={billingSections.transactions.href}>
                查看流水 <ArrowRight data-icon="inline-end" />
              </Link>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      {entries?.length ? (
        <CardContent>
          <Table aria-label={title}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">项目</TableHead>
                <TableHead scope="col" className="hidden sm:table-cell">
                  时间
                </TableHead>
                <TableHead scope="col" className="text-right">
                  变动积分
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry, i) => {
                const movement = presentMovement(entry);
                return (
                  <TableRow key={entry.id ?? i}>
                    <TableCell className="py-3 whitespace-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={movement.variant}>
                          {movement.label}
                        </Badge>
                        <span className="wrap-anywhere">
                          {movement.purpose}
                        </span>
                      </div>
                      {movement.time && (
                        <time
                          className="mt-1 block text-xs text-muted-foreground sm:hidden"
                          dateTime={entry.created_at}
                        >
                          {movement.time}
                        </time>
                      )}
                      {!preview &&
                        entry.source === "promotional" &&
                        entry.id && (
                          <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
                            流水号 {entry.id}
                          </p>
                        )}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground tabular-nums sm:table-cell">
                      {movement.time ? (
                        <time dateTime={entry.created_at}>{movement.time}</time>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium wrap-anywhere whitespace-normal tabular-nums">
                      {movement.amount}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      ) : (
        <CardContent>
          <ContentState title="暂无积分流水" icon={ReceiptText} />
        </CardContent>
      )}
      {!preview && (sizeControl || onPrevious || onNext) && (
        <CardFooter className="flex flex-wrap justify-between gap-2">
          <p
            className="text-sm text-muted-foreground tabular-nums"
            role="status"
          >
            第 {page} 页 · 本页 {entries?.length ?? 0} 条
          </p>
          <div
            className="flex flex-wrap items-center gap-2"
            aria-label="积分流水分页"
            role="group"
          >
            {sizeControl}
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="上一页"
              onClick={onPrevious}
              disabled={!onPrevious}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="下一页"
              onClick={onNext}
              disabled={!onNext}
            >
              <ChevronRight />
            </Button>
          </div>
        </CardFooter>
      )}
    </Card>
  );
}
