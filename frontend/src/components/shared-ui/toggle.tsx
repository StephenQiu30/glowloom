"use client";

import { createContext, useContext, type ComponentProps } from "react";
import { cn } from "cn";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const projectToggleSizes = {
  toolbar:
    "h-(--toolbar-control-size) min-w-(--toolbar-control-size) px-2 text-xs leading-[18px] max-md:text-sm max-md:leading-5",
  workspace:
    "h-(--toolbar-control-size) min-w-0 px-2 text-xs leading-[18px] font-normal max-md:text-sm max-md:leading-5",
  hero: "h-8 min-w-0 px-3 text-[length:var(--ui-text-control)] leading-(--ui-leading-control) font-medium",
} as const;

export function AppToggle({
  className,
  size = "default",
  ...props
}: Omit<ComponentProps<typeof Toggle>, "size"> & {
  size?:
    ComponentProps<typeof Toggle>["size"] | keyof typeof projectToggleSizes;
}) {
  const projectSize =
    size && Object.hasOwn(projectToggleSizes, size)
      ? projectToggleSizes[size as keyof typeof projectToggleSizes]
      : undefined;
  return (
    <Toggle
      size={
        projectSize ? null : (size as ComponentProps<typeof Toggle>["size"])
      }
      className={cn(projectSize, className)}
      {...props}
    />
  );
}

type ProjectToggleSize = keyof typeof projectToggleSizes;
const ToggleSizeContext = createContext<ProjectToggleSize | undefined>(
  undefined,
);

export function AppToggleGroup({
  density,
  className,
  children,
  ...props
}: ComponentProps<typeof ToggleGroup> & { density: ProjectToggleSize }) {
  return (
    <ToggleGroup
      data-size={density}
      className={cn(
        density === "hero" &&
          "rounded-full border border-border/50 bg-secondary/80 p-1",
        className,
      )}
      {...props}
    >
      <ToggleSizeContext.Provider value={density}>
        {children}
      </ToggleSizeContext.Provider>
    </ToggleGroup>
  );
}

export function AppToggleGroupItem({
  className,
  size,
  ...props
}: ComponentProps<typeof ToggleGroupItem>) {
  const density = useContext(ToggleSizeContext);
  return (
    <ToggleGroupItem
      size={density ? null : size}
      data-size={density}
      className={cn(
        density && projectToggleSizes[density],
        density === "hero" &&
          "rounded-full text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:shadow-xs",
        className,
      )}
      {...props}
    />
  );
}
