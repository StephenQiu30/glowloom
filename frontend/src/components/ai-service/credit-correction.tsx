"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Undo2 } from "lucide-react";
import {
  correctAdminCreditSettlement,
  getAdminCreditSettlement,
} from "@/api/aiGateway";
import { authErrorMessage } from "@/components/auth/contracts";
import {
  Confirmation,
  type ConfirmAction,
} from "@/components/governance/confirmation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RequestError } from "@/lib/request";
import { AiServiceAction } from "./admin-action";

type Props = {
  disabled: boolean;
  onCorrected: () => void;
  onDenied: (error: unknown) => void;
};

export function CreditCorrection({
  disabled,
  children,
  menuTrigger,
  ...props
}: Props & {
  children?: (open: () => void) => ReactNode;
  menuTrigger?: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      {children ? (
        children(() => setOpen(true))
      ) : (
        <AiServiceAction
          ref={button}
          icon={Undo2}
          label="更正扣费"
          variant="outline"
          disabled={disabled}
          onClick={() => setOpen(true)}
        />
      )}
      <Dialog open={open && !disabled} onOpenChange={setOpen}>
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            const trigger = button.current ?? menuTrigger?.current;
            if (trigger?.isConnected && !trigger.disabled) {
              event.preventDefault();
              trigger.focus();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>更正扣费</DialogTitle>
            <DialogDescription>
              核实错扣后，整笔积分将一次退回原空间。
            </DialogDescription>
          </DialogHeader>
          {open && !disabled && <ReviewSettlement {...props} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReviewSettlement({ onDenied, onCorrected }: Omit<Props, "disabled">) {
  const [ref, setRef] = useState("");
  const [row, setRow] = useState<API.CreditSettlement>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
  const flight = useRef<AbortController | null>(null);
  const id = useId();
  useEffect(() => () => flight.current?.abort(), []);

  async function lookup(e?: FormEvent) {
    e?.preventDefault();
    if (flight.current) return;
    const value = ref.trim();
    setRow(undefined);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
      setError("请输入完整的请求号或结算流水号。");
      return;
    }
    const controller = new AbortController();
    flight.current = controller;
    setLoading(true);
    setError("");
    try {
      const found = await getAdminCreditSettlement(
        { id: value },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setRow(found);
    } catch (cause) {
      if (!controller.signal.aborted) {
        onDenied(cause);
        setError(authErrorMessage(cause));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
      flight.current = null;
    }
  }

  function review(original: API.CreditSettlement) {
    if (!original.can_correct || original.correction_id) return;
    const amount = original.credits.toLocaleString("zh-CN");
    setConfirm({
      title: "确认更正扣费",
      effect:
        "向“" +
        original.label +
        "”退回 " +
        amount +
        " 积分，并恢复原有限额与预算中的可用额度。此操作无法撤销。",
      confirmLabel: "退回 " + amount + " 积分",
      reason: true,
      password: true,
      destructive: true,
      run: async (reason, signal, key) => {
        try {
          const receipt = await correctAdminCreditSettlement(
            { id: original.request_id },
            { settlement_id: original.settlement_id, reason },
            { signal, headers: { "Idempotency-Key": key } },
          );
          if (signal.aborted) return;
          setRow(receipt);
        } catch (cause) {
          if (!signal.aborted && cause instanceof RequestError) {
            if (cause.status === 409) void lookup();
            if (cause.code !== "reauthentication_required") onDenied(cause);
          }
          throw cause;
        }
      },
    });
  }

  return (
    <>
      <form onSubmit={lookup} className="flex items-end gap-2">
        <Field>
          <FieldLabel htmlFor={id}>请求号或结算流水号</FieldLabel>
          <Input
            id={id}
            required
            disabled={loading}
            autoComplete="off"
            value={ref}
            onChange={(e) => {
              setRef(e.target.value);
              setRow(undefined);
              setError("");
            }}
          />
        </Field>
        <Button variant="outline" type="submit" disabled={loading}>
          {loading ? "核对中…" : "核对"}
        </Button>
      </form>
      {error && <FieldError>{error}</FieldError>}
      {row && (
        <div className="grid gap-4 text-sm" aria-live="polite">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 break-all [&_dt]:text-muted-foreground">
            <dt>{row.payer === "team" ? "团队空间" : "个人空间"}</dt>
            <dd>{row.label}</dd>
            <dt>发起人 ID</dt>
            <dd>{row.actor_id}</dd>
            <dt>请求号</dt>
            <dd>{row.request_id}</dd>
            <dt>结算时间</dt>
            <dd>{new Date(row.settled_at).toLocaleString("zh-CN")}</dd>
            <dt>原实扣</dt>
            <dd>{row.credits.toLocaleString("zh-CN")} 积分</dd>
            {row.correction_id && (
              <>
                <dt>状态</dt>
                <dd>已整单退回</dd>
                <dt>更正流水号</dt>
                <dd>{row.correction_id}</dd>
                {row.corrected_at && (
                  <>
                    <dt>更正时间</dt>
                    <dd>
                      {new Date(row.corrected_at).toLocaleString("zh-CN")}
                    </dd>
                  </>
                )}
                <dt>经办人 ID</dt>
                <dd>{row.operator_id}</dd>
                <dt>更正原因</dt>
                <dd>{row.reason}</dd>
              </>
            )}
          </dl>
          {!row.correction_id &&
            (row.can_correct ? (
              <Button className="justify-self-end" onClick={() => review(row)}>
                整单退回
              </Button>
            ) : (
              <Typeset>请先核实原单的预算记录，暂时无法更正。</Typeset>
            ))}
        </div>
      )}
      <Confirmation
        key={confirm ? "review" : "closed"}
        action={confirm}
        onClose={() => setConfirm(null)}
        onDone={onCorrected}
      />
    </>
  );
}
