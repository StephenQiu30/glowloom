"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;
import { cn } from "cn";
import type { PageSearch } from "./product-search";
import { resolveAdminSection, type Screen } from "./routes";
import { ProductFooter } from "./product-footer";

export type PageOptions = {
  owner: symbol;
  screen: Screen;
  search?: PageSearch;
  hideSearch?: boolean;
  inlineActions?: boolean;
};

// Only the stable setter is shared with pages. Header updates do not subscribe
// every page to shell state or rerender the editor on each search keystroke.
export const PageOptionsContext = createContext<Dispatch<
  SetStateAction<PageOptions | null>
> | null>(null);

export function PageLayout({
  screen,
  children,
  fullBleed = false,
  search,
  hideSearch = false,
  inlineActions = screen === "conversations",
}: Omit<PageOptions, "owner"> & {
  children: ReactNode;
  fullBleed?: boolean;
}) {
  const setOptions = useContext(PageOptionsContext);
  const owner = useRef(Symbol("page"));
  useIsomorphicLayoutEffect(() => {
    if (!setOptions) return;
    const id = owner.current;
    setOptions({ owner: id, screen, search, hideSearch, inlineActions });
    return () => {
      setOptions((current) => (current?.owner === id ? null : current));
    };
  }, [screen, search, hideSearch, inlineActions, setOptions]);

  return (
    <div
      data-page={screen}
      data-full-bleed={fullBleed}
      className={cn(
        "product-page",
        screen === "conversations" && "h-full",
        !fullBleed && !resolveAdminSection(screen) && "workspace-page",
      )}
    >
      {children}
      {screen !== "assets" &&
        screen !== "subjects" &&
        screen !== "conversations" &&
        screen !== "motion-studio" &&
        screen !== "marketing-studio" && <ProductFooter />}
    </div>
  );
}
