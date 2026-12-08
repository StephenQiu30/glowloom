"use client";

import { useRef, useState, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { IconAction } from "@/components/ui/icon-action";
import { Toolbar } from "@/components/ui/toolbar";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";

export function ShareLinkField({
  url,
  label = "分享链接",
  iconActions,
}: {
  url: string;
  label?: string;
  iconActions?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [manualCopy, setManualCopy] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setManualCopy(false);
      toast.success("链接已复制", { id: "share-link-copy" });
    } catch {
      if (iconActions) setManualCopy(true);
      input.current?.focus();
      input.current?.select();
      toast.error("请手动复制已选中的链接", { id: "share-link-copy" });
    }
  }
  const linkField = (
    <InputGroup>
      <InputGroupInput
        ref={input}
        aria-label={label}
        value={url}
        readOnly
        autoFocus={manualCopy}
        onFocus={(event) => event.currentTarget.select()}
      />
      {!iconActions && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton onClick={copy} size="sm">
            <Copy data-icon="inline-start" aria-hidden="true" />
            复制链接
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );

  return iconActions ? (
    <>
      <Toolbar role="group" aria-label="分享操作" className="justify-center">
        <IconAction icon={Copy} label="复制链接" onClick={copy} />
        {iconActions}
      </Toolbar>
      {manualCopy && linkField}
    </>
  ) : (
    linkField
  );
}
