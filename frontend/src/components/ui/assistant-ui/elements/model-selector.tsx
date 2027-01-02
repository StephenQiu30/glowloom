"use client";

// assistant-ui Elements · Model Selector (Standalone, Radix).
// Controlled selection only. cmdk's active row is independent of the saved model.
import { Typeset } from "@/components/ui/typeset";
import {
  useEffect,
  useEffectEvent,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { cn } from "cn";
import { useHoverDropdown } from "@/hooks/use-hover-dropdown";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export type ModelOption = {
  id: string;
  name: string;
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  keywords?: readonly string[];
};

export function ModelSelectorValue({
  name,
  icon,
}: Pick<ModelOption, "name" | "icon">) {
  return (
    <>
      {icon}
      <Typeset
        as="span"
        data-slot="model-selector-value"
        className="min-w-0 truncate"
        title={name}
      >
        {name}
      </Typeset>
    </>
  );
}

type ModelSelectorProps = {
  label: string;
  models: readonly ModelOption[];
  value?: string;
  disabled?: boolean;
  empty?: string;
  onValueChange: (value: string) => void;
};

export function ModelSelectorList({
  label,
  models,
  value,
  disabled,
  empty,
  onValueChange,
  searchRef,
}: ModelSelectorProps & { searchRef?: Ref<HTMLInputElement> }) {
  return (
    <Command
      label={`搜索${label}`}
      defaultValue={value || undefined}
      className="h-auto"
    >
      <CommandInput
        data-slot="model-selector-search"
        ref={searchRef}
        placeholder={`搜索${label}`}
        disabled={disabled}
      />
      <CommandList
        data-slot="model-selector-list"
        label={label}
        className="overscroll-contain"
      >
        <CommandEmpty data-slot="model-selector-empty">
          {models.length ? "未找到匹配的模型" : empty}
        </CommandEmpty>
        <CommandGroup data-slot="model-selector-group">
          {models.map((model) => (
            <CommandItem
              data-slot="model-selector-item"
              key={model.id}
              value={model.id}
              keywords={[model.name, ...(model.keywords ?? [])]}
              disabled={disabled || model.disabled}
              data-checked={model.id === value}
              aria-current={model.id === value || undefined}
              onSelect={() => onValueChange(model.id)}
              className="min-h-9 gap-2 rounded-lg py-2 data-[checked=true]:bg-foreground/10 max-md:min-h-(--ui-control-size-touch) pointer-coarse:min-h-(--ui-control-size-touch) data-selected:bg-foreground/5"
            >
              {model.icon}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <ModelSelectorValue name={model.name} />
                {model.description && (
                  <Typeset as="span" variant="caption" className="truncate">
                    {model.description}
                  </Typeset>
                )}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

export function ModelSelector({
  trigger,
  align = "start",
  className,
  onOpen,
  onValueChange,
  ...props
}: ModelSelectorProps & {
  trigger: ReactElement;
  align?: "start" | "end";
  className?: string;
  onOpen?: () => void;
}) {
  const menu = useHoverDropdown(!props.disabled);
  const open = menu.open && !props.disabled;
  const opened = useEffectEvent(() => onOpen?.());
  useEffect(() => {
    if (open) opened();
  }, [open]);
  const search = useRef<HTMLInputElement>(null);
  return (
    <Popover open={open} onOpenChange={menu.onOpenChange}>
      <PopoverTrigger
        asChild
        data-slot="model-selector-trigger"
        disabled={props.disabled}
        {...menu.popoverTriggerProps}
        onClick={(event) => {
          menu.popoverTriggerProps.onClick(event);
          if (event.defaultPrevented) search.current?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          menu.onOpenChange(true);
          search.current?.focus();
        }}
      >
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        {...menu.contentProps}
        onPointerDownCapture={menu.activateOnInteraction}
        onFocusCapture={menu.activateOnInteraction}
        data-slot="model-selector-content"
        data-canvas-no-zoom=""
        data-canvas-shortcuts-ignore=""
        aria-label={props.label}
        align={align}
        sideOffset={6}
        collisionPadding={12}
        className={cn(
          "max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-y-auto rounded-xl p-0",
          className,
        )}
      >
        <ModelSelectorList
          searchRef={search}
          {...props}
          onValueChange={(id) => {
            onValueChange(id);
            menu.onOpenChange(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
