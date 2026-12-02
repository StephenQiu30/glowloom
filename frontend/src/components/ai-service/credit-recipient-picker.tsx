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
}: {
  value?: API.CreditRecipient;
  onSelect: (value: API.CreditRecipient) => void;
  disabled: boolean;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <Field>
      <FieldLabel htmlFor="credit-recipient">收款人</FieldLabel>
      {value && !editing ? (
        <Button
          id="credit-recipient"
          variant="outline"
          type="button"
          disabled={disabled}
          className="justify-between"
          onClick={() => setEditing(true)}
        >
          {recipientLabel(value)}
          <ChevronsUpDown />
        </Button>
      ) : (
        <RecipientSearch
          disabled={disabled}
          onSelect={(recipient) => {
            onSelect(recipient);
            setEditing(false);
          }}
        />
      )}
    </Field>
  );
}

function RecipientSearch({
  disabled,
  onSelect,
}: {
  disabled: boolean;
  onSelect: (recipient: API.CreditRecipient) => void;
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<API.CreditRecipient[]>([]);
  const [status, setStatus] = useState("正在查询…");
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchAiCreditRecipients(
        { q: query },
        { signal: controller.signal },
      ).then(
        (results) => {
          if (controller.signal.aborted) return;
          setRows(results);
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
  }, [query]);
  return (
    <Command shouldFilter={false} className="rounded-md border">
      <CommandInput
        id="credit-recipient"
        placeholder="搜索名称或账号"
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
    : `${value.label} · ${value.login || "个人"}`;
}
