"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { RecordPopover } from "@/components/insights/record-popover";
import { ActionMenu } from "@/components/governance/action-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  ChartColumn,
  ClipboardCheck,
  Coins,
  RefreshCw,
  Undo2,
} from "lucide-react";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ContentState } from "@/components/layout/content-state";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogAction,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast } from "@/components/feedback/notification";
import { CreditCorrection } from "./credit-correction";
import { CreditAccounts } from "./credit-accounts";
import { CreditGrants } from "./credit-grants";
import { readAiConfiguration } from "@/api/aiGateway";
import {
  CreditsForm,
  ReconciliationForm,
  type UnknownReconciliationRow,
} from "./admin-forms";
import { ButtonGroup } from "@/components/ui/button-group";
import { AiServiceTable } from "./admin-table";
import { AiServiceAction } from "./admin-action";
import { mutationMessage } from "./mutation-message";
import { getSessionGeneration, RequestError } from "@/lib/request";
import type { RunMutation } from "./admin-fields";
import { Loading, ReadState } from "@/components/insights/shared";

const tabs = { accounts: "用户积分", orders: "赠送单", reconcile: "对账" };
type Action = "fund" | "reconcile";
export function CreditManagement({ actorID }: { actorID: string }) {
  const mobile = useIsMobile();
  const [accessLost, setAccessLost] = useState(false);
  const [tab, setTab] = useState<keyof typeof tabs>("accounts");
  const [revision, refresh] = useState(0);
  const [action, setAction] = useState<Action>();
  const [attempt, setAttempt] = useState("");
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const focusFallback = useRef<HTMLHeadingElement>(null);
  const dirty = useRef(false),
    submitting = useRef(false),
    trigger = useRef<HTMLElement | null>(null);
  const { data, error, mutate } = useSWR(
    tab === "reconcile"
      ? ["credit-reconciliation", actorID, getSessionGeneration(), revision]
      : null,
    async () => {
      const config = await readAiConfiguration();
      const unknown = Array.isArray(config?.unknown)
        ? (config.unknown as UnknownReconciliationRow[])
        : [];
      return { unknown };
    },
  );
  const denied =
    error instanceof RequestError && [401, 403].includes(error.status);
  if ((denied || accessLost) && action) {
    setAction(undefined);
    setDiscard(false);
  }
  function notifyGrantReceipt(order: API.CreditGrantOrder) {
    toast.success(
      `${order.recipient_label} 已到账 ${order.credits.toLocaleString("zh-CN")} 积分`,
      {
        id: `credit-grant-receipt:${order.id}`,
        description: order.event_id ? (
          <span className="flex flex-col gap-0.5 break-all">
            <Typeset as="span">发放单 {order.id}</Typeset>
            <Typeset as="span">钱包流水 {order.event_id}</Typeset>
          </span>
        ) : (
          <Typeset as="span" className="break-all">
            发放单 {order.id}
          </Typeset>
        ),
      },
    );
  }
  function checkAccess(error: unknown) {
    if (error instanceof RequestError && [401, 403].includes(error.status))
      setAccessLost(true);
  }
  function refreshBilling() {
    setAccessLost(false);
    refresh((r) => r + 1);
  }
  function open(next: Action, id = "") {
    if (accessLost || denied) return;
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dirty.current = false;
    setAttempt(id);
    setAction(next);
  }
  function close() {
    dirty.current = false;
    setAction(undefined);
  }
  const run: RunMutation = async (command, message, reload = true) => {
    if (submitting.current) return false;
    submitting.current = true;
    setBusy(true);
    try {
      await command();
      if (message) toast.success(message);
      if (reload) refresh((r) => r + 1);
      return true;
    } catch (cause) {
      checkAccess(cause);
      toast.error(mutationMessage(cause));
      return false;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const submitAndClose: RunMutation = async (...args) => {
    const ok = await run(...args);
    if (ok) close();
    return ok;
  };
  const showAnalysis = tab === "accounts" && !accessLost && !denied;
  const analysisUrl = "/admin/analytics?view=credits";
  const billingActions = (
    <ButtonGroup aria-label="账务操作">
      <AiServiceAction
        label="刷新账务"
        variant="outline"
        icon={RefreshCw}
        disabled={busy}
        onClick={refreshBilling}
      />
      {!mobile && showAnalysis && (
        <AiServiceAction
          label="积分分析"
          variant="outline"
          icon={ChartColumn}
          href={analysisUrl}
        />
      )}
      <CreditCorrection
        menuTrigger={menuTrigger}
        key={actorID}
        disabled={busy || accessLost || denied}
        onDenied={checkAccess}
        onCorrected={refreshBilling}
      >
        {mobile && showAnalysis
          ? (openReview) => (
              <ActionMenu
                triggerRef={menuTrigger}
                label="更多账务操作"
                disabled={busy}
              >
                <DropdownMenuItem asChild>
                  <Link href={analysisUrl}>
                    <ChartColumn />
                    积分分析
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={openReview}>
                  <Undo2 />
                  更正扣费
                </DropdownMenuItem>
              </ActionMenu>
            )
          : undefined}
      </CreditCorrection>
      {tab === "reconcile" ? (
        <AiServiceAction
          label="手动对账"
          variant="outline"
          icon={ClipboardCheck}
          disabled={busy || accessLost || !!error || !data}
          onClick={() => open("reconcile")}
        />
      ) : (
        <AiServiceAction
          label="赠送积分"
          variant="outline"
          icon={Coins}
          disabled={busy || accessLost}
          onClick={() => open("fund")}
        />
      )}
    </ButtonGroup>
  );
  return (
    <TooltipProvider>
      <Tabs
        className="admin-page"
        value={tab}
        onValueChange={(v) => setTab(v as keyof typeof tabs)}
      >
        <Typeset as="h1" className="sr-only" ref={focusFallback} tabIndex={-1}>
          平台账务
        </Typeset>
        <HeaderNavigation label="账务管理" active={tab}>
          <TabsList variant="line" aria-label="账务管理">
            {Object.entries(tabs).map(([id, label]) => (
              <TabsTrigger value={id} key={id}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </HeaderNavigation>
        {(accessLost || (tab === "reconcile" && (!!error || !data))) && (
          <PageActionToolbar label="积分管理操作">
            {billingActions}
          </PageActionToolbar>
        )}
        {accessLost ? (
          <ReadState error="forbidden" retry={refreshBilling} />
        ) : (
          <>
            <TabsContent value="accounts">
              <CreditAccounts
                actorID={actorID}
                revision={revision}
                actions={billingActions}
              />
            </TabsContent>
            <TabsContent value="orders" className="grid gap-4">
              <CreditGrants
                actions={billingActions}
                onError={checkAccess}
                actorID={actorID}
                revision={revision}
                run={run}
                busy={busy}
              />
            </TabsContent>
            <TabsContent value="reconcile">
              {error ? (
                <ReadState
                  error={denied ? "forbidden" : "unavailable"}
                  retry={() => void mutate()}
                />
              ) : !data ? (
                <Loading />
              ) : (
                <AiServiceTable
                  label="待对账请求"
                  toolbarActions={billingActions}
                  columns={
                    mobile
                      ? ["原请求 / 原尝试", "状态", "操作"]
                      : ["原请求", "原尝试", "状态", "操作"]
                  }
                  empty="暂无待对账请求"
                  rows={data.unknown.map((row) => ({
                    id: row.attempt_id,
                    label: row.request_id,
                    terms: [row.attempt_id],
                    cells: [
                      ...(mobile
                        ? [
                            <div key="ids" className="flex items-center">
                              <Typeset as="span" className="text-xs">
                                {row.request_id.slice(0, 8)}
                              </Typeset>
                              <RecordPopover
                                label={`查看请求 ${row.request_id.slice(0, 8)} 的编号`}
                                fields={[
                                  ["原请求", row.request_id],
                                  ["原尝试", row.attempt_id],
                                ]}
                              />
                            </div>,
                          ]
                        : [row.request_id, row.attempt_id]),
                      "待核对",
                      <AiServiceAction
                        key="review"
                        icon={ClipboardCheck}
                        label="核对账单"
                        onClick={() => open("reconcile", row.attempt_id)}
                      />,
                    ],
                  }))}
                />
              )}
            </TabsContent>
          </>
        )}
        <Dialog
          open={!!action}
          onOpenChange={(v) => {
            if (!v && !busy) {
              if (dirty.current) setDiscard(true);
              else close();
            }
          }}
        >
          <DialogContent
            className="max-h-[90dvh] min-w-0 overflow-x-hidden overflow-y-auto sm:max-w-md"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              (trigger.current?.isConnected
                ? trigger.current
                : focusFallback.current
              )?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {action === "fund" ? "赠送积分" : "供应商账单对账"}
              </DialogTitle>
              <DialogDescription>
                {action === "fund"
                  ? "确认后，通用积分将立即计入所选空间。"
                  : "按原始请求和供应商凭据核对费用。"}
              </DialogDescription>
            </DialogHeader>
            <div
              onChangeCapture={() => {
                dirty.current = true;
              }}
            >
              {action === "fund" ? (
                <CreditsForm
                  onIssued={(orders) => {
                    orders.forEach(notifyGrantReceipt);
                    close();
                    refreshBilling();
                  }}
                  onRecipientChange={() => {
                    dirty.current = true;
                  }}
                  busy={busy}
                  run={run}
                />
              ) : data && !error ? (
                <ReconciliationForm
                  busy={busy}
                  run={submitAndClose}
                  unknown={data.unknown}
                  initialAttempt={attempt}
                />
              ) : (
                <ContentState title="暂时无法读取对账请求" />
              )}
            </div>
          </DialogContent>
        </Dialog>
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>放弃当前修改？</AlertDialogTitle>
              <AlertDialogDescription>
                关闭后需要重新填写表单。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>继续填写</AlertDialogCancel>
              <AlertDialogAction onClick={close}>放弃修改</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </Tabs>
    </TooltipProvider>
  );
}
