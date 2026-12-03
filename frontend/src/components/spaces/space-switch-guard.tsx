"use client";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";

export type SpaceSwitchCheck = () =>
  boolean | "unsent" | Promise<boolean | "unsent">;
export const SpaceSwitchGuards = createContext<Set<SpaceSwitchCheck> | null>(
  null,
);

/** Only explicit user switches consult editors. Losing access always invalidates the old space. */
export function useSpaceSwitchGuard(check: SpaceSwitchCheck) {
  const guards = useContext(SpaceSwitchGuards);
  const current = useRef(check);
  useLayoutEffect(() => {
    current.current = check;
  }, [check]);
  useEffect(() => {
    if (!guards) return;
    const read = () => current.current();
    guards.add(read);
    return () => {
      guards.delete(read);
    };
  }, [guards]);
}
