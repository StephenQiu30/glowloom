"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type Ref,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";

export const PageToolbarContext = createContext<HTMLElement | null | undefined>(
  undefined,
);
export const HeaderActionsContext = createContext<
  HTMLElement | null | undefined
>(undefined);

export type PageActionsRegistration = {
  owner: symbol;
  presentation: "adjacent" | "replace-base";
};
export const PageActionsContext = createContext<
  | {
      target: HTMLElement | null;
      filtersTarget?: HTMLElement | null;
      hasNavigation?: boolean;
      registerNavigation?: () => () => void;
      setPresentation?: Dispatch<
        SetStateAction<PageActionsRegistration | null>
      >;
    }
  | undefined
>(undefined);

/** One row owns the width budget for both navigation and management actions. */
export function PageBar({
  filters,
  filtersRef,
  actionsRef,
  children,
  label = "页面工具",
  inline = false,
}: {
  filters?: ReactNode;
  filtersRef?: Ref<HTMLDivElement>;
  actionsRef?: Ref<HTMLDivElement>;
  children?: ReactNode;
  label?: string;
  inline?: boolean;
}) {
  return (
    <div className="product-page-bar" data-inline={inline || undefined}>
      <div className="product-page-filters" ref={filtersRef}>
        {filters}
      </div>
      <div className="product-page-tools" role="group" aria-label={label}>
        {children}
        {actionsRef && (
          <div className="product-page-tools-slot" ref={actionsRef} />
        )}
      </div>
    </div>
  );
}

export function PageToolsProvider({
  children,
  base,
  onBaseHiddenChange,
}: {
  children: ReactNode;
  base?: (hidden: boolean) => ReactNode;
  onBaseHiddenChange?: (hidden: boolean) => void;
}) {
  const [filtersTarget, setFiltersTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [navigationCount, setNavigationCount] = useState(0);
  const [registration, setPresentation] =
    useState<PageActionsRegistration | null>(null);
  const baseHidden = registration?.presentation === "replace-base";
  useLayoutEffect(() => {
    onBaseHiddenChange?.(baseHidden);
  }, [baseHidden, onBaseHiddenChange]);
  const registerNavigation = useMemo(
    () => () => {
      setNavigationCount((count) => count + 1);
      return () => setNavigationCount((count) => Math.max(0, count - 1));
    },
    [],
  );
  const hasNavigation = navigationCount > 0;
  const value = useMemo(
    () => ({
      target,
      filtersTarget,
      hasNavigation,
      registerNavigation,
      setPresentation,
    }),
    [target, filtersTarget, hasNavigation, registerNavigation],
  );
  return (
    <PageActionsContext.Provider value={value}>
      <PageBar filtersRef={setFiltersTarget} actionsRef={setTarget}>
        {base?.(baseHidden)}
      </PageBar>
      {children}
    </PageActionsContext.Provider>
  );
}

/** Navigation mounts in the shared header. Page filters & actions mount in the unified page bar. */
export function PageToolbar({
  portal,
  children,
  slot = "navigation",
  presentation = "adjacent",
}: {
  portal: boolean;
  children: ReactNode;
  slot?:
    "navigation" | "header-filters" | "actions" | "filters" | "header-actions";
  presentation?: PageActionsRegistration["presentation"];
}) {
  const navigation = useContext(PageToolbarContext);
  const headerActions = useContext(HeaderActionsContext);
  const actions = useContext(PageActionsContext);
  const owner = useRef(Symbol("page-actions"));
  const target =
    slot === "header-actions"
      ? headerActions
      : slot === "actions"
        ? actions?.target
        : slot === "filters"
          ? actions?.filtersTarget
          : navigation;
  const setPresentation = actions?.setPresentation;
  const registerNavigation = actions?.registerNavigation;
  useLayoutEffect(() => {
    if (!portal || slot !== "navigation" || !target || !registerNavigation)
      return;
    return registerNavigation();
  }, [portal, slot, target, registerNavigation]);
  useLayoutEffect(() => {
    if (
      !portal ||
      slot !== "actions" ||
      presentation !== "replace-base" ||
      !target ||
      !setPresentation
    )
      return;
    const id = owner.current;
    setPresentation({ owner: id, presentation });
    return () =>
      setPresentation((current) => (current?.owner === id ? null : current));
  }, [portal, slot, target, setPresentation, presentation]);
  if (!portal || target === undefined) return children;
  return target ? createPortal(children, target) : null;
}

/** Keep page-level tabs beside actions while retaining the parent Tabs context. */
export function PageFilterTabs({ children }: { children: ReactNode }) {
  const header = useContext(PageToolbarContext);
  const actions = useContext(HeaderActionsContext);
  return (
    <PageToolbar portal slot={header && actions ? "navigation" : "filters"}>
      <div className="product-page-tabs">{children}</div>
    </PageToolbar>
  );
}

export function PageActionToolbar({
  children,
  filters,
  label = "页面操作",
  selection = false,
  local = false,
}: {
  children?: ReactNode;
  filters?: ReactNode;
  label?: string;
  selection?: boolean;
  local?: boolean;
}) {
  const host = useContext(PageActionsContext);
  const headerActionsHost = useContext(HeaderActionsContext);
  const navigationHost = useContext(PageToolbarContext);
  const queryControls = filters ? (
    <Toolbar
      role="group"
      aria-label="列表查询"
      data-table-filters=""
      className="max-md:[&_[data-slot=input]]:min-h-11 max-md:[&_[data-slot=select-trigger]]:min-h-11"
    >
      {filters}
    </Toolbar>
  ) : null;
  const useHeaderSlot =
    !local && Boolean(host) && !selection && Boolean(headerActionsHost);
  const useHeaderFilters =
    useHeaderSlot && host?.hasNavigation === false && Boolean(navigationHost);
  const actions = children ? (
    useHeaderSlot ? (
      <ToolbarGroup
        separated
        role="group"
        aria-label={label}
        className="product-page-action-group"
      >
        {children}
      </ToolbarGroup>
    ) : (
      <Toolbar
        role="group"
        aria-label={label}
        className="product-page-action-group"
        data-toolbar-selection={selection || undefined}
      >
        {children}
      </Toolbar>
    )
  ) : null;
  if (local || !host) {
    return queryControls ? (
      <PageBar inline filters={queryControls}>
        {actions}
      </PageBar>
    ) : (
      actions
    );
  }
  const filtersSlot = useHeaderFilters ? "header-filters" : "filters";
  const actionsSlot = useHeaderSlot ? "header-actions" : "actions";
  return (
    <>
      {queryControls && (
        <PageToolbar portal slot={filtersSlot}>
          {queryControls}
        </PageToolbar>
      )}
      {actions && (
        <PageToolbar portal slot={actionsSlot}>
          {actions}
        </PageToolbar>
      )}
    </>
  );
}
