"use client";

import { useEffect, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import { searchAiCreditRecipients } from "@/api/aiGateway";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Field, FieldLabel } from "@/components/ui/field";

export function CreditRecipientPicker({
  value,
  onSelect,
  disabled,
  kind,
}: {
  value?: API.CreditRecipient;
  onSelect: (value: API.CreditRecipient | undefined) => void;
  disabled: boolean;
  kind?: "personal" | "team";
}) {
  return (
    <Field>
      <FieldLabel htmlFor="credit-recipient">发放对象</FieldLabel>
      {value ? (
        <Button
          id="credit-recipient"
          variant="outline"
          type="button"
          disabled={disabled}
          className="justify-between"
          onClick={() => onSelect(undefined)}
        >
          {recipientLabel(value)}
          <ChevronsUpDown />
        </Button>
      ) : (
        <RecipientSearch
          key={kind}
          kind={kind}
          disabled={disabled}
          onSelect={onSelect}
        />
      )}
    </Field>
  );
}

function RecipientSearch({
  disabled,
  onSelect,
  kind,
}: {
  disabled: boolean;
  onSelect: (recipient: API.CreditRecipient) => void;
  kind?: "personal" | "team";
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<API.CreditRecipient[]>([]);
  const [status, setStatus] = useState("正在查询…");
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchAiCreditRecipients(
        { q: query, kind },
        { signal: controller.signal },
      ).then(
        (results) => {
          if (controller.signal.aborted) return;
          setRows(kind ? results.filter((row) => row.kind === kind) : results);
          setStatus("没有匹配的收款人");
        },
        () => {
          if (!controller.signal.aborted)
            setStatus("查询失败，请重新打开重试。");
        },
      );
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [kind, query]);
  return (
    <Command shouldFilter={false} className="rounded-md border">
      <CommandInput
        id="credit-recipient"
        placeholder={kind === "team" ? "搜索团队名称" : "搜索名称或账号"}
        value={query}
        onValueChange={(nextQuery) => {
          setRows([]);
          setStatus("正在查询…");
          setQuery(nextQuery);
        }}
        disabled={disabled}
      />
      <CommandList className="max-h-40">
        <CommandEmpty>{status}</CommandEmpty>
        {rows.map((row) => (
          <CommandItem
            key={row.scope_id}
            value={row.scope_id}
            disabled={disabled}
            onSelect={() => onSelect(row)}
          >
            {recipientLabel(row)}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}

function recipientLabel(value: API.CreditRecipient) {
  return value.kind === "team"
    ? `${value.label} · 团队`
    : `${value.label} · 个人${value.login ? " · " + value.login : ""}`;
}
