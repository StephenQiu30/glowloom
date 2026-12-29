"use client";

import type { ComponentProps } from "react";
import { Search } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";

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
