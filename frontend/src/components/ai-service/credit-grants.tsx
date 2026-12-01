"use client";

import { useState, type ReactNode } from "react";
import { ClipboardCheck } from "lucide-react";
import {
  issuePendingAiCreditGrant,
  withdrawAiCreditGrant,
} from "@/api/aiGateway";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import { AiServiceAction } from "./admin-action";
import type { RunMutation } from "./admin-fields";
import { AiServiceTable } from "./admin-table";

const orderStates = {
  pending: "待发放",
  issued: "已入账",
  rejected: "已拒绝",
  withdrawn: "已撤回",
} satisfies Record<API.CreditGrantOrder["state"], string>;

export function CreditGrants({
  actorID,
  orders,
  busy,
  run,
  toolbarActions,
}: {
  actorID: string;
  orders: API.CreditGrantOrder[];
  busy: boolean;
  run: RunMutation;
  toolbarActions?: ReactNode;
}) {
  const [selectedID, setSelectedID] = useState<string>();
  const [reviewFailed, setReviewFailed] = useState(false);
  const order = orders.find(({ id }) => id === selectedID);
  const pending = order?.state === "pending";

  async function issue() {
    if (!order || !pending) return;
    setReviewFailed(false);
    const ok = await run(
      () => issuePendingAiCreditGrant({ id: order.id }),
      "赠送积分已到账。",
    );
    if (ok) setSelectedID(undefined);
    else setReviewFailed(true);
  }

  async function withdraw() {
    if (!order || order.state !== "pending" || order.proposer_id !== actorID)
      return;
    setReviewFailed(false);
    if (
      await run(() => withdrawAiCreditGrant({ id: order.id }), "赠送单已撤回。")
    )
      setSelectedID(undefined);
    else setReviewFailed(true);
  }

  return (
    <>
      <AiServiceTable
        toolbarActions={toolbarActions}
        label="积分赠送单"
        columns={["受款空间", "积分", "业务凭据", "状态", "操作"]}
        empty="暂无积分赠送单"
        rows={orders.map((row) => ({
          id: row.id,
          label: row.recipient_label,
          terms: [row.scope_id, row.key],
          status: orderStates[row.state],
          cells: [
            row.recipient_label,
            row.credits,
            row.key,
            orderStates[row.state],
            <AiServiceAction
              key="inspect"
              icon={ClipboardCheck}
              label={row.state === "pending" ? "处理赠送单" : "查看赠送单"}
              disabled={busy}
              onClick={() => {
                setReviewFailed(false);
                setSelectedID(row.id);
              }}
            />,
          ],
        }))}
      />
      <Dialog
        open={Boolean(order)}
        onOpenChange={(open) => {
          if (!open && !busy) setSelectedID(undefined);
        }}
      >
        {order && (
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {pending ? "处理积分赠送单" : "积分赠送单"}
              </DialogTitle>
              <DialogDescription>
                {orderStates[order.state]} · {order.credits} 通用积分
              </DialogDescription>
            </DialogHeader>
            <dl className="grid gap-3 text-sm [&_dd]:break-all [&_dt]:text-muted-foreground">
              <div>
                <dt>受款空间</dt>
                <dd>
                  {order.recipient_label} ·{" "}
                  {order.recipient_kind === "team" ? "团队" : "个人"}
                </dd>
                <dd>{order.scope_id}</dd>
              </div>
              <div>
                <dt>业务凭据</dt>
                <dd>{order.key}</dd>
              </div>
              <div>
                <dt>赠送原因</dt>
                <dd>{order.reason}</dd>
              </div>
              <div>
                <dt>发放单号</dt>
                <dd>{order.id}</dd>
              </div>
              <div>
                <dt>提交人 ID</dt>
                <dd>{order.proposer_id}</dd>
              </div>
              {order.decided_by && (
                <div>
                  <dt>经办人 ID</dt>
                  <dd>{order.decided_by}</dd>
                </div>
              )}
              {order.event_id && (
                <div>
                  <dt>钱包流水号</dt>
                  <dd>{order.event_id}</dd>
                </div>
              )}
            </dl>
            {reviewFailed && (
              <Alert variant="destructive" role="alert">
                <AlertDescription>
                  操作未完成。请刷新列表核对原单，再重试。
                </AlertDescription>
              </Alert>
            )}
            {pending && (
              <DialogFooter>
                {order.proposer_id === actorID && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void withdraw()}
                  >
                    撤回赠送单
                  </Button>
                )}
                <Button disabled={busy} onClick={() => void issue()}>
                  确认发放 {order.credits} 积分
                </Button>
              </DialogFooter>
            )}
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
