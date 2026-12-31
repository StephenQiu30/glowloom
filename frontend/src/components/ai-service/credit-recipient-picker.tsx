"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useId, useState } from "react";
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
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export function CreditRecipientPicker({
  value,
  onSelect,
  disabled,
  kind,
}: {
  value?: API.CreditRecipient;
  onSelect: (value: API.CreditRecipient | undefined) => void;
  disabled: boolean;
  kind: "personal" | "team";
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<API.CreditRecipient[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [revision, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchAiCreditRecipients(
        { q: query, kind },
        { signal: controller.signal },
      ).then(
        (results) => {
          if (controller.signal.aborted) return;
          setRows(results.filter((row) => row.kind === kind));
          setStatus("ready");
        },
        () => {
          if (!controller.signal.aborted) setStatus("error");
        },
      );
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, kind, revision]);
  const options =
    value && !rows.some((row) => row.scope_id === value.scope_id)
      ? [value, ...rows]
      : rows;
  return (
    <div className="grid min-w-0 gap-3">
      <Field className="min-w-0">
        <FieldLabel htmlFor={id + "-search"}>
          搜索{kind === "team" ? "团队" : "个人"}
        </FieldLabel>
        <Input
          id={id + "-search"}
          type="search"
          value={query}
          disabled={disabled}
          placeholder={
            kind === "team" ? "团队名称或空间 ID" : "姓名、账号或空间 ID"
          }
          onChange={(event) => {
            setQuery(event.target.value);
            setRows([]);
            setStatus("loading");
          }}
        />
      </Field>
      <Field className="min-w-0">
        <FieldLabel htmlFor={id + "-recipient"}>发放对象</FieldLabel>
        <NativeSelect
          id={id + "-recipient"}
          className="w-full min-w-0"
          disabled={disabled || status === "error"}
          value={value?.scope_id || ""}
          onChange={(event) => {
            onSelect(
              options.find((row) => row.scope_id === event.target.value),
            );
          }}
        >
          <NativeSelectOption value="">
            {status === "loading" ? "正在查询…" : "选择发放对象"}
          </NativeSelectOption>
          {options.map((row) => (
            <NativeSelectOption key={row.scope_id} value={row.scope_id}>
              {recipientLabel(row)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {status === "ready" && !options.length && (
          <Typeset variant="muted">没有匹配的对象</Typeset>
        )}
        {status === "error" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setStatus("loading");
              retry((n) => n + 1);
            }}
          >
            查询失败，重试
          </Button>
        )}
      </Field>
    </div>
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
          <Typeset as="span" className="max-w-40 truncate">
            {value?.label || "全部空间"}
          </Typeset>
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
