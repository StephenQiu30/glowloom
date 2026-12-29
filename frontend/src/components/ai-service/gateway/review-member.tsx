"use client";
import { useId, useRef, useState } from "react";
import { reviewGatewayMember } from "@/api/aiGateway";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/feedback/notification";
import { memberName, optionKey } from "./route-settings";
import { errorMessage, short } from "./presentation";

export function ReviewMember({
  directory,
  refresh,
  disabled,
}: {
  directory: API.GatewayDirectory;
  refresh: () => Promise<unknown>;
  disabled: boolean;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const operation = useRef("");
  const flight = useRef(false);
  const s = directory.service;
  const options = (directory.options ?? []).filter(
    (o) =>
      !directory.reviewed?.some(
        (m) => m.eligible && optionKey(o) === optionKey(m),
      ),
  );
  const selected = options.find((o) => optionKey(o) === value);
  async function review() {
    if (flight.current || !s || !selected || !reason.trim()) return;
    setPending(true);
    flight.current = true;
    setProblem("");
    try {
      operation.current ||= crypto.randomUUID();
      await reviewGatewayMember({
        model_id: s.model_id,
        operation_key: operation.current,
        reason: reason.trim(),
        route_id: selected.route_id,
        credential_id: selected.credential_id,
      });
      setValue("");
      setReason("");
      operation.current = "";
      toast.success("已核验成员。勾选并保存路由后才会分配请求。");
      await refresh();
    } catch (error) {
      setProblem(errorMessage(error, "核验未确认，请刷新目录后再试。"));
    } finally {
      setPending(false);
      flight.current = false;
    }
  }
  if (!s || !options.length) return null;
  return (
    <section className="space-y-3 border-t pt-4">
      <h3 className="font-medium">核验备用成员</h3>
      <Field>
        <FieldLabel htmlFor={id + "option"}>同合同线路与凭据</FieldLabel>
        <NativeSelect
          value={value}
          id={id + "option"}
          className="max-w-full"
          disabled={pending || disabled}
          onChange={(e) => {
            operation.current = "";
            setProblem("");
            setValue(e.target.value);
          }}
        >
          <NativeSelectOption value="">选择可核验成员</NativeSelectOption>
          {options.map((o) => (
            <NativeSelectOption value={optionKey(o)} key={optionKey(o)}>
              {memberName(o)} · {short(o.credential_id)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>
          仅检查授权模型列表，沿用服务当前采购价，不发送生成请求。
        </FieldDescription>
      </Field>
      {selected ? (
        <>
          <Field>
            <FieldLabel htmlFor={id + "review"}>核验原因</FieldLabel>
            <Input
              id={id + "review"}
              value={reason}
              maxLength={240}
              disabled={pending || disabled}
              onChange={(e) => {
                operation.current = "";
                setReason(e.target.value);
              }}
            />
          </Field>
          <Button
            variant="outline"
            onClick={() => void review()}
            disabled={pending || disabled || !reason.trim()}
          >
            {pending ? "正在核验" : "核验成员"}
          </Button>
        </>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
