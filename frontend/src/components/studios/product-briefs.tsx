"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { readErrorMessage } from "@/lib/read-error";
import { ProductForm, type ImagePin } from "./product-form";
import { ProductShare } from "./product-share";
import { briefLabel, useBriefs } from "./product";

export function ProductBriefs({
  owner,
  pid,
  chosen,
  suggestedImage,
  choose,
  disabled,
}: {
  owner: string;
  pid: string;
  chosen: string;
  suggestedImage?: ImagePin;
  choose: (id: string) => void;
  disabled: boolean;
}) {
  const items = useBriefs(owner, pid);
  const [mode, setMode] = useState<"view" | "create" | "version" | "share">(
    "view",
  );
  const current = items.data?.find((b) => b.id === chosen);
  if (items.error)
    return (
      <div role="alert" className="text-sm">
        {readErrorMessage(items.error)}
        <Button size="sm" variant="ghost" onClick={() => void items.mutate()}>
          重试
        </Button>
      </div>
    );
  if (!items.data) return <Typeset role="status">正在读取商品…</Typeset>;
  const ask =
    mode === "create" || !items.data.length || (mode === "version" && current);
  if (ask)
    return (
      <ProductForm
        key={mode + "/" + chosen}
        owner={owner}
        pid={pid}
        source={mode === "version" ? current : undefined}
        suggestedImage={suggestedImage}
        onSave={async (b) => {
          await items.mutate();
          choose(b.id);
          setMode("view");
        }}
        onCancel={items.data.length ? () => setMode("view") : undefined}
      />
    );
  return (
    <div className="grid min-w-0 gap-3">
      <OptionSelect
        className="w-full"
        label="商品版本"
        value={current?.id ?? ""}
        disabled={disabled}
        options={[
          { value: "", label: "请选择商品版本" },
          ...items.data.map((b) => ({ value: b.id, label: briefLabel(b) })),
        ]}
        onValueChange={(id) => {
          choose(id);
          setMode("view");
        }}
      />
      {current && (
        <div className="min-w-0 space-y-1 text-sm wrap-anywhere">
          <Typeset className="font-medium">
            {current.name} · {current.sku}
          </Typeset>
          <Typeset className="text-muted-foreground">
            {current.packaging} · {current.brand_color}
          </Typeset>
          <ul className="list-inside list-disc">
            {current.approved_claims.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          {current.unavailable && (
            <Typeset role="alert">包装图已变化，请保存新版本。</Typeset>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-1">
        <Button
          disabled={disabled}
          variant="secondary"
          size="sm"
          onClick={() => setMode("create")}
        >
          新增商品
        </Button>
        {current?.can_manage && (
          <>
            <Button
              disabled={disabled}
              variant="ghost"
              size="sm"
              onClick={() => setMode("version")}
            >
              新包装版本
            </Button>
            <Button
              disabled={disabled}
              variant="ghost"
              size="sm"
              onClick={() => setMode(mode === "share" ? "view" : "share")}
            >
              {mode === "share" ? "收起共享" : "管理共享"}
            </Button>
          </>
        )}
      </div>
      {current?.can_manage && mode === "share" && (
        <ProductShare
          owner={owner}
          key={current.id}
          pid={pid}
          brief={current}
          onWithdraw={async () => {
            choose("");
            setMode("view");
            await items.mutate();
          }}
        />
      )}
    </div>
  );
}
