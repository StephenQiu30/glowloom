"use client";
import useSWR from "swr";
import { useRef, useState } from "react";
import { listProductBriefs } from "@/api/productBrief";
import { isProjectID } from "@/components/projects/project";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";

export function validBrief(b: API.ProductBrief) {
  return (
    isProjectID(b?.id) &&
    isProjectID(b.image_id) &&
    Number.isSafeInteger(b.image_revision) &&
    b.image_revision > 0 &&
    typeof b.name === "string" &&
    !!b.name.trim() &&
    typeof b.sku === "string" &&
    !!b.sku.trim() &&
    typeof b.packaging === "string" &&
    !!b.packaging.trim() &&
    /^#[0-9A-F]{6}$/.test(b.brand_color) &&
    Array.isArray(b.approved_claims) &&
    b.approved_claims.length > 0 &&
    b.approved_claims.every((c) => typeof c === "string" && !!c.trim())
  );
}
export function briefLabel(b: API.ProductBrief) {
  return [
    b.name,
    b.sku,
    b.packaging,
    b.id.slice(0, 6),
    b.shared ? "已共享" : "",
    b.unavailable ? "参考图已变更" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function useBriefs(owner: string, pid: string, enabled = true) {
  return useSWR(enabled ? [owner, pid, "product-briefs"] : null, async () => {
    const items = await listProductBriefs({ pid });
    if (!Array.isArray(items) || !items.every(validBrief))
      throw new Error("invalid product brief");
    return items;
  });
}
export function replacements(
  current: API.ProductBrief,
  items: API.ProductBrief[],
) {
  return items.filter(
    (b) =>
      !b.unavailable &&
      b.id !== current.id &&
      b.name === current.name &&
      b.sku === current.sku &&
      (b.image_id !== current.image_id ||
        b.image_revision !== current.image_revision) &&
      b.approved_claims.length === current.approved_claims.length &&
      b.approved_claims.every(
        (claim, i) => claim === current.approved_claims[i],
      ),
  );
}

// Preserve the command identity across a lost response. Any edited input
// requires a different key, even if the previous call never returned.
export function useProductCommand() {
  const active = useRef(false);
  const last = useRef<{ fingerprint: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(
    fields: unknown,
    action: (requestID: string) => Promise<void>,
  ) {
    if (active.current) return;
    const fingerprint = JSON.stringify(fields);
    if (last.current?.fingerprint !== fingerprint)
      last.current = { fingerprint, id: crypto.randomUUID() };
    active.current = true;
    setBusy(true);
    setError("");
    try {
      await action(last.current.id);
      last.current = null;
    } catch (cause) {
      setError(
        cause instanceof RequestError && cause.status === 409
          ? "请核对包装图和版本，目标项目须选用内容相同的图片。"
          : cause instanceof RequestError && cause.status === 422
            ? "请检查商品信息及核准卖点。"
            : readErrorMessage(cause),
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { submit, busy, error };
}
