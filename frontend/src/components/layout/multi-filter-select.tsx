"use client";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

export function MultiFilterSelect({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { label: string; value: string }[];
  value: string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={value.length ? "secondary" : "ghost"}
          data-variant="filter"
          data-active={value.length > 0 || undefined}
          disabled={disabled}
          aria-label={label}
        >
          {label}
          {value.length > 0 && (
            <span className="tabular-nums">{value.length}</span>
          )}
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        data-canvas-no-zoom
        onMouseDown={(e) => e.stopPropagation()}
      >
        <DropdownMenuGroup>
          {options.map((o) => (
            <DropdownMenuCheckboxItem
              key={o.value}
              checked={value.includes(o.value)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(checked) =>
                onChange(
                  options
                    .map((item) => item.value)
                    .filter((item) =>
                      item === o.value ? checked : value.includes(item),
                    ),
                )
              }
            >
              {o.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            disabled={!value.length}
            onSelect={() => onChange([])}
          >
            清空{label}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
