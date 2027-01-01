"use client";
import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/feedback/notification";
import { collectWallet, walletSheets } from "./wallet-export";

export function WalletExportButton() {
  const active = useRef<AbortController | null>(null);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function download() {
    if (active.current) {
      active.current.abort();
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setCount(0);
    try {
      const wallet = await collectWallet(signal, setCount);
      const { default: write } = await import("write-excel-file/browser");
      signal.throwIfAborted();
      const blob = await write(walletSheets(wallet)).toBlob();
      signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        "积分账单-" +
        new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }) +
        ".xlsx";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("已生成账单，共 " + wallet.entries.length + " 笔流水");
    } catch {
      if (!signal.aborted) toast.error("未能导出完整账单，请刷新账户后重试");
    } finally {
      active.current = null;
      setCount(null);
    }
  }
  return (
    <Button size="sm" variant="outline" onClick={download}>
      <Download data-icon="inline-start" />
      {count === null ? "导出全部 Excel" : "取消导出 · " + count + " 笔"}
    </Button>
  );
}
