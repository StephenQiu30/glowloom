"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { setGatewayExecutionLimit } from "@/api/aiGateway";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { count, errorMessage } from "./presentation";

export function ExecutionLimit({
  current,
  ceiling,
  refresh,
}: {
  current: number;
  ceiling: number;
  refresh: () => Promise<API.GatewayInspection | undefined>;
}) {
  const [rpm, setRPM] = useState(String(current));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const valid =
    /^[1-9]\d*$/.test(rpm) && Number(rpm) <= ceiling && Number(rpm) !== current;
  return (
    <Collapsible className="py-1 text-sm">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm">
          <ChevronDown />
          调整执行限流 · 每组 {count(current)} 次/分
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <form
          className="mt-3 space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !valid) return;
            setBusy(true);
            setMessage("");
            try {
              const saved = await setGatewayExecutionLimit({
                rpm: Number(rpm),
              });
              const actual = await refresh();
              if (
                saved.rpm !== Number(rpm) ||
                actual?.protection?.executionLimit !== Number(rpm)
              )
                setMessage("生效值未确认，请刷新服务后核对。");
            } catch (err) {
              setMessage(
                errorMessage(err, "保存结果未确认，请刷新服务后核对。"),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="gateway-rpm">每分钟请求数</Label>
            <Input
              id="gateway-rpm"
              className="w-28"
              type="number"
              min={1}
              max={ceiling}
              step={1}
              required
              value={rpm}
              disabled={busy}
              onChange={(e) => setRPM(e.target.value)}
            />
            <Button size="sm" disabled={!valid || busy}>
              {busy ? "确认中…" : "保存限额"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setRPM(String(ceiling))}
            >
              填入部署上限 {count(ceiling)}
            </Button>
          </div>
          <Typeset variant="caption">
            所有实例共享。按调用方分组，登记应用另取应用限额和本值中较低者。保存后下一次执行生效，已有计数保留，恢复与结算独立。
          </Typeset>
          {message && (
            <Typeset role="alert" className="text-destructive">
              {message}
            </Typeset>
          )}
        </form>
      </CollapsibleContent>
    </Collapsible>
  );
}
