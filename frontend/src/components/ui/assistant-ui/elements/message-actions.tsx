"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon, QuoteIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/feedback/notification";

const touchSize = "max-md:size-11 pointer-coarse:size-11";

// Standalone Message Actions. Code and replies share the clipboard receipt.
export function MessageCopy({
  text,
  kind,
}: {
  text: string;
  kind: "回复" | "未完回复" | "代码";
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const code = kind === "代码";
  const label = "复制" + kind;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (code) toast.success("已复制代码");
    } catch {
      setCopied(false);
      toast.error(
        code ? "复制未完成，请选择代码复制" : "复制未完成，请选择文字复制",
      );
    }
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size={code ? "xs" : "icon-sm"}
      aria-label={label}
      title={label}
      onClick={copy}
      className={code ? undefined : touchSize}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {code && "复制"}
      {copied && !code && (
        <span role="status" className="sr-only">
          已{label}
        </span>
      )}
    </Button>
  );
}

export function MessageActions({
  text,
  incomplete,
  onQuote,
  children,
}: {
  text: string;
  incomplete: boolean;
  onQuote?: (trigger: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  return (
    <footer
      data-slot="message-actions"
      aria-label="回复操作"
      className="mt-1.5 flex flex-wrap items-center gap-0.5 text-muted-foreground"
    >
      <MessageCopy text={text} kind={incomplete ? "未完回复" : "回复"} />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className={touchSize}
        title="引用"
        aria-label="引用"
        disabled={!onQuote}
        onClick={(event) => onQuote?.(event.currentTarget)}
      >
        <QuoteIcon />
      </Button>
      {children}
    </footer>
  );
}
