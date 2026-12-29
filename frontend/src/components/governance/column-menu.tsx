"use client";
import { ActionMenu } from "./action-menu";
import type { ReactNode } from "react";
import {
  DropdownMenuGroup,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
export function ColumnMenu({
  children,
  label,
  columns,
  visibility,
  onChange,
}: {
  children: ReactNode;
  label: string;
  columns: { id: string; label: string }[];
  visibility: Record<string, boolean>;
  onChange: (id: string, visible: boolean) => void;
}) {
  return (
    <ActionMenu label={label}>
      <DropdownMenuGroup>{children}</DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>显示列</DropdownMenuLabel>
        {columns.map((c) => (
          <DropdownMenuCheckboxItem
            key={c.id}
            checked={visibility[c.id] !== false}
            onCheckedChange={(checked) => onChange(c.id, checked)}
            onSelect={(e) => e.preventDefault()}
          >
            {c.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuGroup>
    </ActionMenu>
  );
}
