"use client";

import type { ComponentProps, ReactNode } from "react";
import { FunnelX, Search, SlidersHorizontal } from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import { IconAction } from "@/components/ui/icon-action";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type SearchProps = Omit<ComponentProps<"input">, "type"> & {
  "aria-label": string;
  submitLabel?: string;
};

export function ListSearch({
  className = "w-44 sm:w-52",
  submitLabel,
  ...input
}: SearchProps) {
  return (
    <InputGroup className={className}>
      <InputGroupInput type="search" autoComplete="off" {...input} />
      <InputGroupAddon align={submitLabel ? "inline-end" : "inline-start"}>
        {submitLabel ? (
          <InputGroupButton
            type="submit"
            size="icon-xs"
            aria-label={submitLabel}
            title={submitLabel}
            disabled={input.disabled}
          >
            <Search />
          </InputGroupButton>
        ) : (
          <Search aria-hidden />
        )}
      </InputGroupAddon>
    </InputGroup>
  );
}

export function ListFilterSelect({
  label,
  children,
  ...props
}: ComponentProps<typeof Select> & { label: string; children: ReactNode }) {
  return (
    <Select {...props}>
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>{children}</SelectGroup>
      </SelectContent>
    </Select>
  );
}

export function ListFilterActions({
  expanded,
  count,
  disabled,
  onReset,
  collapseLabel = "收起更多筛选",
}: {
  expanded: boolean;
  count: number;
  disabled: boolean;
  onReset?: () => void;
  collapseLabel?: string;
}) {
  const label = expanded
    ? collapseLabel
    : "更多筛选" + (count ? "（" + count + "）" : "");
  return (
    <ButtonGroup aria-label="筛选操作">
      <CollapsibleTrigger asChild>
        <IconAction
          icon={SlidersHorizontal}
          label={label}
          variant={expanded || count ? "secondary" : "outline"}
        />
      </CollapsibleTrigger>
      <IconAction
        type="submit"
        variant="outline"
        disabled={disabled}
        icon={Search}
        label="查询"
      />
      <IconAction
        type={onReset ? "button" : "reset"}
        variant="outline"
        disabled={disabled}
        onClick={onReset}
        icon={FunnelX}
        label="重置筛选"
      />
    </ButtonGroup>
  );
}
