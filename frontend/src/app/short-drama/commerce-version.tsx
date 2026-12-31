"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { PackageOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ProductBriefs } from "@/components/studios/product-briefs";
import type { ImagePin } from "@/components/studios/product-form";

export function CommerceVersion({
  owner,
  pid,
  chosen,
  current,
  suggestedImage,
  onChoose,
  disabled,
}: {
  owner: string;
  pid: string;
  chosen: string;
  current?: API.ProductBrief;
  suggestedImage?: ImagePin;
  onChoose: (id: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = current
    ? `${current.name} · ${current.sku} · ${current.packaging}`
    : chosen
      ? "请重新选择可用的商品版本"
      : "选择或登记商品版本";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled}
          className="mb-2 max-w-full shrink-0"
        >
          <PackageOpen data-icon="inline-start" />
          <Typeset as="span" className="truncate">
            {label}
          </Typeset>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>电商短剧 · 商品资料</DialogTitle>
          <DialogDescription>
            核对本次创作使用的包装图和卖点。切换版本会开启新的对话，并保留输入草稿。
          </DialogDescription>
        </DialogHeader>
        <ProductBriefs
          pid={pid}
          owner={owner}
          disabled={disabled}
          chosen={chosen}
          suggestedImage={suggestedImage}
          choose={(id) => {
            if (disabled) return;
            onChoose(id);
            if (id) setOpen(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
