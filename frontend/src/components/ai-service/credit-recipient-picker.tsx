"use client";

import { useEffect, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import { searchAiCreditRecipients } from "@/api/aiGateway";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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

export function CreditScopeFilter({
  value,
  onSelect,
}: {
  value?: API.CreditRecipient;
  onSelect: (value?: API.CreditRecipient) => void;
}) {
  const [open, setOpen] = useState(false);
  function select(next?: API.CreditRecipient) {
    onSelect(next);
    setOpen(false);
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={`空间范围，${value?.label || "全部空间"}`}
        >
          <span className="max-w-40 truncate">
            {value?.label || "全部空间"}
          </span>
          <ChevronsUpDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="空间范围"
        className="max-w-(--radix-popover-content-available-width)"
      >
        <RecipientSearch
          disabled={false}
          onSelect={select}
          onAll={() => select()}
        />
      </PopoverContent>
    </Popover>
  );
}

function RecipientSearch({
  disabled,
  onSelect,
  kind,
  onAll,
}: {
  disabled: boolean;
  onAll?: () => void;
  onSelect: (recipient: API.CreditRecipient) => void;
  kind?: "personal" | "team";
}) {
  const filtering = Boolean(onAll);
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
          setStatus(filtering ? "没有匹配的空间" : "没有匹配的收款人");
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
  }, [kind, query, filtering]);
  return (
    <Command shouldFilter={false}>
      <CommandInput
        id="credit-recipient"
        aria-label={filtering ? "搜索空间" : "发放对象"}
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
        {onAll && !query && (
          <CommandItem value="all" onSelect={onAll}>
            全部空间
          </CommandItem>
        )}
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
