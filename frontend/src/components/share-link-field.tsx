"use client";

import { useRef } from "react";
import { Copy } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";

export function ShareLinkField({
  url,
  label = "分享链接",
}: {
  url: string;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("链接已复制");
    } catch {
      input.current?.focus();
      input.current?.select();
      toast.error("请手动复制已选中的链接");
    }
  }
  return (
    <InputGroup>
      <InputGroupInput
        ref={input}
        aria-label={label}
        value={url}
        readOnly
        onFocus={(event) => event.currentTarget.select()}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton onClick={copy} size="sm">
          <Copy aria-hidden="true" />
          复制链接
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
