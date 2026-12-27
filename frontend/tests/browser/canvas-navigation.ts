import { createContext, useContext } from "react";

// The Pi fixture shares the app's providers across client-side route changes.
export const CanvasFixturePush = createContext<((url: string) => void) | null>(
  null,
);

export function useRouter() {
  const push = useContext(CanvasFixturePush);
  return {
    push: push ?? ((url: string) => window.location.assign(url)),
    replace: (url: string) => window.location.replace(url),
    back: () => window.history.back(),
    refresh: () => window.location.reload(),
  };
}
export function useSearchParams() {
  return new URLSearchParams(window.location.search);
}
export function usePathname() {
  return window.location.pathname;
}
