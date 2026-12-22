"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Search, X, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToolbarGroup } from "@/components/ui/toolbar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { screens, screenHref } from "./routes";
import { ExploreSearch } from "./explore-search";
import { ProductInlineSearch } from "./product-inline-search";

export type PageSearch = {
  mode?: "command" | "inline" | "explore" | "hidden";
  alwaysExpanded?: boolean;
  value: string;
  onValueChange: (value: string) => void;
  onSearch: (value: string) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
};
const destinations = screens.filter((screen) =>
  ["home", "explore", "canvas-home", "assets", "subjects", "projects"].includes(
    screen.id,
  ),
);
const subscribePlatform = () => () => {};
const getPlatformKey = () =>
  /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const getServerPlatformKey = () => "Ctrl";

/** One command palette per BasicLayout; result data stays in its owning page. */
export function ProductSearch({
  search,
  hidden = false,
}: {
  search?: PageSearch;
  hidden?: boolean;
}) {
  return !search || search.mode === "hidden" ? null : search?.mode ===
    "explore" ? (
    <ExploreSearch search={search} />
  ) : search?.mode === "inline" ? (
    <ProductInlineSearch search={search} />
  ) : (
    <ProductCommandSearch search={search} hidden={hidden} />
  );
}

function ProductCommandSearch({
  search: current,
  hidden,
}: {
  search: PageSearch;
  hidden: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const modifier = useSyncExternalStore(
    subscribePlatform,
    getPlatformKey,
    getServerPlatformKey,
  );
  const disabled = hidden || Boolean(current.disabled);
  if (hidden && open) setOpen(false);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      if (
        disabled ||
        (!open &&
          document.querySelector('[role="dialog"], [role="alertdialog"]')) ||
        (event.target instanceof Element &&
          event.target.closest('input[type="password"]'))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!open)
        returnFocusRef.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
      setOpen((value) => !value);
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [disabled, open]);
  function submit(query: string) {
    if (disabled) return;
    current.onSearch(query.trim());
    setOpen(false);
  }
  const matches = destinations.filter((screen) =>
    screen.name.includes(current.value.trim()),
  );
  return (
    <>
      <ToolbarGroup className={hidden ? "hidden" : undefined}>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                data-size="toolbar-icon"
                className={hidden ? "hidden" : undefined}
                hidden={hidden}
                aria-label={current.label}
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-keyshortcuts="Meta+K Control+K"
                disabled={disabled}
                ref={triggerRef}
                onClick={(event) => {
                  returnFocusRef.current = event.currentTarget;
                  setOpen(true);
                }}
              >
                <Search />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {current.label}（{modifier}+K）
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </ToolbarGroup>
      <Dialog open={open && !hidden} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton
          className="top-1/2 -translate-y-1/2 overflow-hidden rounded-xl! p-0"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const previous = returnFocusRef.current;
            if (previous?.isConnected && previous !== document.body)
              previous.focus();
            else triggerRef.current?.focus();
          }}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{current.label}</DialogTitle>
            <DialogDescription>
              输入关键词后搜索，或选择页面跳转。
            </DialogDescription>
          </DialogHeader>
          <Command shouldFilter={false} label={current.label}>
            <CommandInput
              aria-label={current.label}
              placeholder={current.placeholder ?? current.label}
              value={current.value}
              onValueChange={current.onValueChange}
              disabled={disabled}
              maxLength={512}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (event.nativeEvent.isComposing || event.keyCode === 229)
                )
                  event.preventDefault();
              }}
            />
            <CommandList className="max-h-[min(18rem,calc(100dvh-8rem))]">
              <CommandGroup heading="搜索">
                <CommandItem
                  value="page-search"
                  disabled={disabled}
                  onSelect={() => submit(current.value)}
                  className="min-h-11"
                >
                  <Search />
                  {current.label}
                  <CommandShortcut>↵</CommandShortcut>
                </CommandItem>
                {current.value ? (
                  <CommandItem
                    value="clear-search"
                    disabled={disabled}
                    className="min-h-11"
                    onSelect={() => {
                      current.onValueChange("");
                      submit("");
                    }}
                  >
                    <X />
                    清除搜索
                  </CommandItem>
                ) : null}
              </CommandGroup>
              {matches.length ? (
                <CommandGroup heading="跳转">
                  {matches.map((screen) => (
                    <CommandItem
                      key={screen.id}
                      value={screen.id}
                      className="min-h-11"
                      onSelect={() => {
                        setOpen(false);
                        router.push(screenHref(screen.id));
                      }}
                    >
                      <ArrowUpRight />
                      {screen.name}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
