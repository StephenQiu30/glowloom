"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import {
  ArrowRight,
  LockKeyhole,
  LockKeyholeOpen,
  ArrowUpRight,
  ArrowDownLeft,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Fragment, type ReactNode } from "react";
import { WalletExportButton } from "./wallet-export-button";
import { billingSections } from "./billing-sections";
import {
  formatCredits,
  payerLabel,
  presentMovement,
} from "./wallet-presentation";

function MovementDetails({ entry }: { entry: API.WalletEntry }) {
  const charge = entry.request_charge;
  const movement = presentMovement(entry);
  if ((!entry.operation_id || !charge) && !entry.grant_order_id) return null;
  const supplementalCharge =
    charge?.state === "settled" || charge?.state === "corrected"
      ? Number(charge.charged) - Number(charge.reserved)
      : 0;
  const status =
    charge?.state === "corrected"
      ? "已整单退回"
      : charge?.state === "settled"
        ? "已结算"
        : charge?.state === "released"
          ? "预占已释放"
          : charge?.state === "unknown"
            ? "费用待核对"
            : "处理中";
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`查看${movement.purpose}明细`}
        >
          详情
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{charge ? "消费明细" : "发放明细"}</DialogTitle>
          <DialogDescription>{movement.purpose}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-sm">
          {charge ? (
            <>
              <dt className="text-muted-foreground">当前状态</dt>
              <dd>{status}</dd>
              {(
                [
                  ["初始预占", charge.reserved],
                  ["当前预占", charge.held],
                  [
                    charge.state === "corrected" ? "原实扣" : "实际扣除",
                    charge.charged,
                  ],
                  ["已释放", charge.released],
                ] as const
              ).map(([label, amount]) => (
                <Fragment key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{formatCredits(amount)} 积分</dd>
                </Fragment>
              ))}
              {supplementalCharge > 0 && (
                <>
                  <dt className="text-muted-foreground">其中补扣</dt>
                  <dd className="tabular-nums">
                    {formatCredits(String(supplementalCharge))} 积分
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">请求号</dt>
              <dd className="wrap-anywhere">{entry.operation_id}</dd>
            </>
          ) : (
            <>
              <dt className="text-muted-foreground">到账积分</dt>
              <dd className="tabular-nums">{movement.amount}</dd>
              <dt className="text-muted-foreground">发放单号</dt>
              <dd className="wrap-anywhere">{entry.grant_order_id}</dd>
            </>
          )}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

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
  const entries = preview ? wallet.entries?.slice(0, 8) : wallet.entries;
  const title = preview ? "最近流水" : "账户变动记录";
  const Container = preview ? "section" : Card;
  return (
    <Container
      className={
        preview
          ? "flex min-w-0 flex-col gap-3 border-t py-5 sm:px-3 lg:border-t-0 lg:border-l"
          : undefined
      }
    >
      <CardHeader>
        <CardTitle>
          <Typeset as="h2">{title}</Typeset>
        </CardTitle>
        <CardDescription>{payerLabel(wallet.payer)} · 北京时间</CardDescription>
        {preview ? (
          <CardAction>
            <Button asChild size="sm" variant="ghost">
              <Link href={billingSections.transactions.href}>
                查看流水 <ArrowRight data-icon="inline-end" />
              </Link>
            </Button>
          </CardAction>
        ) : (
          <CardAction>
            <WalletExportButton />
          </CardAction>
        )}
      </CardHeader>
      {preview && entries?.length ? (
        <CardContent>
          <ul aria-label={title} className="divide-y">
            {entries.map((entry, i) => {
              const movement = presentMovement(entry);
              const pending = movement.variant === "outline";
              const incoming = movement.amount.startsWith("+");
              const Icon = pending
                ? entry.kind === "release"
                  ? LockKeyholeOpen
                  : LockKeyhole
                : incoming
                  ? ArrowDownLeft
                  : movement.amount.startsWith("−")
                    ? ArrowUpRight
                    : ReceiptText;
              return (
                <li
                  key={entry.id ?? i}
                  className="flex items-center gap-3 py-4 last:pb-1"
                >
                  <span
                    className={
                      pending
                        ? "grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
                        : "grid size-9 shrink-0 place-items-center rounded-full bg-chart-2/15 text-chart-2"
                    }
                  >
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <Typeset as="div" variant="label">
                      {movement.label}
                    </Typeset>
                    <Typeset
                      variant="caption"
                      className="truncate"
                      title={movement.purpose}
                    >
                      {movement.purpose.replace(/^[^ /]+\/(?=[^ /]+$)/, "")}
                    </Typeset>
                  </div>
                  <div className="max-w-1/2 text-right tabular-nums">
                    <Typeset
                      as="div"
                      className={
                        pending
                          ? "wrap-anywhere text-muted-foreground"
                          : "font-semibold wrap-anywhere"
                      }
                    >
                      {movement.amount}
                    </Typeset>
                    {movement.time && (
                      <time
                        className="text-xs text-muted-foreground"
                        dateTime={entry.created_at}
                      >
                        {movement.time.slice(5)}
                      </time>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </CardContent>
      ) : entries?.length ? (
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
                        <Typeset
                          as="span"
                          className="wrap-anywhere"
                          title={movement.purpose}
                        >
                          {movement.purpose}
                        </Typeset>
                        <MovementDetails entry={entry} />
                      </div>
                      {movement.time && (
                        <time
                          className="mt-1 block text-xs text-muted-foreground sm:hidden"
                          dateTime={entry.created_at}
                        >
                          {movement.time}
                        </time>
                      )}
                      {entry.source === "promotional" &&
                        !entry.grant_order_id &&
                        entry.id && (
                          <Typeset
                            variant="caption"
                            className="mt-1 wrap-anywhere"
                          >
                            流水号 {entry.id}
                          </Typeset>
                        )}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground tabular-nums sm:table-cell">
                      {movement.time ? (
                        <time dateTime={entry.created_at}>{movement.time}</time>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell
                      className={
                        "text-right font-medium whitespace-nowrap tabular-nums " +
                        (movement.variant === "outline"
                          ? "text-muted-foreground"
                          : movement.amount.startsWith("+")
                            ? "text-chart-2"
                            : "")
                      }
                    >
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
          <Typeset variant="muted" className="tabular-nums" role="status">
            第 {page} 页 · 本页 {entries?.length ?? 0} 条
          </Typeset>
          <div
            className="flex flex-wrap items-center gap-2"
            aria-label="积分流水分页"
            role="group"
          >
            {sizeControl}
            <Button
              variant="outline"
              size="icon"
              className="max-md:size-11"
              aria-label="上一页"
              onClick={onPrevious}
              disabled={!onPrevious}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="max-md:size-11"
              aria-label="下一页"
              onClick={onNext}
              disabled={!onNext}
            >
              <ChevronRight />
            </Button>
          </div>
        </CardFooter>
      )}
    </Container>
  );
}
