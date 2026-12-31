"use client";
import { Typeset } from "@/components/ui/typeset";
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
import { lineLabel, optionKey } from "./route-settings";
import { errorMessage } from "./presentation";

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
      toast.success("核验通过，请勾选线路并保存。");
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
      <Typeset as="h3" className="font-medium">
        添加备用线路
      </Typeset>
      <Field>
        <FieldLabel htmlFor={id + "option"}>供应商与密钥</FieldLabel>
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
          <NativeSelectOption value="">选择线路</NativeSelectOption>
          {options.map((o) => (
            <NativeSelectOption value={optionKey(o)} key={optionKey(o)}>
              {lineLabel(o, options, s.code)}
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
            {pending ? "正在核验" : "核验线路"}
          </Button>
        </>
      ) : null}
      {problem ? (
        <Typeset variant="body" role="alert" className="text-destructive">
          {problem}
        </Typeset>
      ) : null}
    </section>
  );
}
