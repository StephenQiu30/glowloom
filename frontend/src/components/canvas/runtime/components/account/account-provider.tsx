"use client";

import { createContext, useContext } from "react";

type AccountContextValue = {
  account: CanvasContract.AccountVO | null;
  ready: boolean;
  error?: Error;
  refresh: () => Promise<CanvasContract.BrowserSessionVO | undefined>;
  adopt: (session: CanvasContract.BrowserSessionVO) => void;
  leave: () => Promise<void>;
  signOut: () => Promise<void>;
  signingOut: boolean;
};

export const CanvasAccountContext = createContext<AccountContextValue | null>(
  null,
);

export function useAccount() {
  const value = useContext(CanvasAccountContext);
  if (!value) throw new Error("AccountProvider missing");
  return value;
}
