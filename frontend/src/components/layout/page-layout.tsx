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
import type { Screen } from "./routes";
import { HomeFooter, ProductFooter } from "./product-footer";

export type PageOptions = {
  owner: symbol;
  screen: Screen;
  search?: PageSearch;
  hideSearch?: boolean;
};

// Only the stable setter is shared with pages. Header updates do not subscribe
// every page to shell state or rerender the editor on each search keystroke.
export const PageOptionsContext = createContext<Dispatch<
  SetStateAction<PageOptions | null>
> | null>(null);

export function PageLayout({
  screen,
  children,
  search,
  hideSearch = false,
  className,
}: Omit<PageOptions, "owner"> & {
  children: ReactNode;
  className?: string;
}) {
  const setOptions = useContext(PageOptionsContext);
  const owner = useRef(Symbol("page"));
  useIsomorphicLayoutEffect(() => {
    if (!setOptions) return;
    const id = owner.current;
    setOptions({ owner: id, screen, search, hideSearch });
    return () => {
      setOptions((current) => (current?.owner === id ? null : current));
    };
  }, [screen, search, hideSearch, setOptions]);

  return (
    <div
      data-page={screen}
      className={cn(
        "product-page workspace-page",
        screen === "conversations" && "h-full",
        className,
      )}
    >
      {children}
      {screen === "home" ? (
        <HomeFooter />
      ) : (
        screen !== "assets" &&
        screen !== "conversations" &&
        screen !== "motion-studio" &&
        screen !== "marketing-studio" && <ProductFooter />
      )}
    </div>
  );
}
