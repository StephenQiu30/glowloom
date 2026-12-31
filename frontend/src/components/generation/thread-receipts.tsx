"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { formatCreditMicros } from "@/components/billing/credit-amount";
import {
  formatBillingMicros,
  generationNotSent,
} from "@/components/billing/billing-outcome";
import { generationStatusLabel, terminalTask, type Task } from "./contracts";
import { RequestError } from "@/lib/request";

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// A provider's delivery or cancellation status alone is not a ledger entry.
export function taskCharge(task: Task) {
  const format =
    task.quote_detail?.version === "gateway.v1"
      ? formatCreditMicros
      : formatBillingMicros;
  const outcome = task.billing_outcome;
  if (outcome?.reconciliation_required) return "费用待核对";
  if (generationNotSent(outcome)) return "未执行 · 预占已释放";
  if (task.status === "quoted" && valid(task.quote_micros))
    return `预估 ${format(task.quote_micros)} · 待确认`;
  switch (outcome?.charge_state) {
    case "settled":
      return valid(outcome.charged_micros)
        ? "实扣 " + format(outcome.charged_micros)
        : "费用待核对";
    case "released":
      return valid(outcome.released_micros) && outcome.charged_micros === 0
        ? "已释放 " + format(outcome.released_micros)
        : "费用待核对";
    case "refund_confirmed":
      return valid(outcome.refunded_micros)
        ? "已退款 " + format(outcome.refunded_micros)
        : "费用待核对";
    case "pending":
      return valid(outcome.reserved_micros)
        ? `预占 ${format(outcome.reserved_micros)} · 待结算`
        : "待结算";
    case undefined:
      if (!outcome && !task.quote_detail) return;
  }
  return "费用待核对";
}

export type ThreadMedia = {
  nodeID: string;
  assetID: string;
  kind: "image" | "video";
  revision: number;
  title: string;
};
type Receipt = {
  id: string;
  media: ThreadMedia[];
  charge?: string;
  status: string;
  ended: boolean;
  label: string;
};

// Both the inline action and the @ picker must use the reviewed revision.
export function referenceableOutput(
  output: API.TaskOutput,
): ThreadMedia | undefined {
  const {
    kind,
    media_asset_id: assetID,
    media_asset_revision: revision,
  } = output;
  if (
    !assetID ||
    !output.id ||
    !valid(revision) ||
    revision < 1 ||
    output.moderation_status !== "passed" ||
    (kind !== "image" && kind !== "video")
  )
    return;
  return {
    nodeID: output.id,
    assetID,
    kind,
    revision,
    title: kind === "image" ? "图片" : "视频",
  };
}

export function resultReferenceError(error: unknown) {
  if (error instanceof RequestError) {
    if (error.code === "invalid_receipt")
      return "无法核对这份作品的版本，请刷新后重新选择。";
    if (error.status === 403 || error.status === 404)
      return "作品已不可用或没有访问权限，请重新选择。";
  }
  return "未能添加参考，请核对素材权限和当前对话。";
}
type Receipts = Map<string, Receipt>;
type Advice = (item: ThreadMedia) => string | undefined;
const Context = createContext<{
  projectID: string;
  receipts: Receipts;
  update: Dispatch<SetStateAction<Receipts>>;
  advice?: Advice;
} | null>(null);

// One mounted conversation owns these projections. No signed URLs, tool
// arguments, editor drafts or raw prompts are shared with the picker.
export function ThreadReceipts({
  projectID,
  children,
  advice,
}: {
  projectID: string;
  children: ReactNode;
  advice?: Advice;
}) {
  const [receipts, update] = useState<Receipts>(() => new Map());
  return (
    <Context.Provider value={{ projectID, receipts, update, advice }}>
      {children}
    </Context.Provider>
  );
}

export function useReferenceAdvice(projectID?: string) {
  const context = useContext(Context);
  return context?.projectID === projectID ? context?.advice : undefined;
}

export function usePublishReceipt(task: Task | null, canReference: boolean) {
  const { projectID, update } = useContext(Context) ?? {};
  useEffect(() => {
    if (!task || !update || task.project_id !== projectID) return;
    const media: ThreadMedia[] = [];
    if (canReference && task.status === "completed") {
      for (const output of task.outputs ?? []) {
        const item = referenceableOutput(output);
        if (item) media.push(item);
      }
    }
    const label = task.capability?.startsWith("image.")
      ? "图片生成"
      : task.capability?.startsWith("video.")
        ? "视频生成"
        : "生成任务";
    const receipt = {
      id: task.id,
      media,
      charge: taskCharge(task),
      status: generationStatusLabel(task) ?? "待核对",
      ended: terminalTask(task.status),
      label,
    };
    update((prev) => new Map(prev).set(task.id, receipt));
    return () =>
      update((prev) => {
        if (prev.get(task.id) !== receipt) return prev;
        const next = new Map(prev);
        next.delete(task.id);
        return next;
      });
  }, [task, projectID, update, canReference]);
}

// A matching task can wake another reader. It cannot authorize adopting an image.
export function useThreadTaskEnded(projectID: string, operationID?: string) {
  const context = useContext(Context);
  return (
    context?.projectID === projectID &&
    !!operationID &&
    context.receipts.get(operationID)?.ended === true
  );
}

export function useThreadMedia(projectID?: string) {
  const context = useContext(Context);
  if (!context || projectID !== context.projectID) return [];
  const items = new Map<string, ThreadMedia>();
  for (const { media } of context.receipts.values())
    for (const item of media)
      items.set(item.assetID + "/" + item.revision, item);
  return Array.from(items.values());
}

export function useToolCharges(ids: readonly string[]) {
  const context = useContext(Context);
  return Array.from(new Set(ids)).flatMap((id) => {
    const receipt = context?.receipts.get(id);
    return receipt?.charge ? [receipt] : [];
  });
}
