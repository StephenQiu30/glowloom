"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { createProductBrief } from "@/api/productBrief";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Field,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import { ProjectTakePicker } from "@/components/assets/project-take-picker";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { validBrief, useProductCommand } from "./product";

export type ImagePin = { image_id: string; image_revision: number };
export function ProductForm({
  owner,
  pid,
  source,
  suggestedImage,
  onSave,
  onCancel,
}: {
  owner: string;
  pid: string;
  source?: API.ProductBrief;
  suggestedImage?: ImagePin;
  onSave: (b: API.ProductBrief) => Promise<void>;
  onCancel?: () => void;
}) {
  const [image, setImage] = useState<ImagePin | undefined>(
    source ? undefined : suggestedImage,
  );
  const { submit, busy, error } = useProductCommand();
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!image) return;
        const data = new FormData(e.currentTarget);
        const text = (key: string) => String(data.get(key) ?? "").trim();
        const fields = {
          ...image,
          sku: text("sku"),
          name: text("name"),
          packaging: text("packaging"),
          brand_color: text("color").toUpperCase(),
          approved_claims: text("claims")
            .split(/\r?\n/)
            .map((c) => c.trim())
            .filter(Boolean),
        };
        void submit(fields, async (request_id) => {
          const b = await createProductBrief(
            { pid },
            { ...fields, request_id },
          );
          if (
            !validBrief(b) ||
            b.image_id !== image.image_id ||
            b.image_revision !== image.image_revision ||
            b.sku !== fields.sku ||
            b.shared
          )
            throw new Error("product version mismatch");
          await onSave(b);
        });
      }}
    >
      <FieldSet className="grid min-w-0 gap-3" disabled={busy}>
        <FieldLegend className="mb-2 text-sm font-medium">
          {source ? "新包装版本" : "新增商品"}
        </FieldLegend>
        <Field>
          <FieldLabel className="flex-col items-start">
            商品名称
            <Input
              name="name"
              required
              defaultValue={source?.name}
              maxLength={120}
              readOnly={!!source}
            />
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel className="flex-col items-start">
            SKU
            <Input
              name="sku"
              required
              defaultValue={source?.sku}
              maxLength={80}
              readOnly={!!source}
            />
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel className="flex-col items-start">
            品牌色
            <Input
              name="color"
              required
              pattern="#[0-9a-fA-F]{6}"
              maxLength={7}
              defaultValue={source?.brand_color}
              placeholder="#RRGGBB"
            />
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel className="flex-col items-start">
            包装特征
            <Input
              name="packaging"
              required
              maxLength={300}
              placeholder="例如，靛蓝纸盒"
            />
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel className="flex-col items-start">
            已核准卖点
            <Textarea
              className="min-h-20"
              name="claims"
              required
              defaultValue={source?.approved_claims.join("\n")}
              readOnly={!!source}
              placeholder="每行一条，最多 12 条"
            />
          </FieldLabel>
        </Field>
        <div className="grid min-w-0 gap-1">
          <Typeset as="span" variant="body">
            {image
              ? `包装图 · ${image.image_id.slice(0, 8)} · v${image.image_revision}`
              : "包装图"}
          </Typeset>
          <ProjectTakePicker
            title="包装"
            owner={owner}
            projectID={pid}
            kind="image"
            disabled={busy}
            onAdopt={(image_id, image_revision) =>
              setImage({ image_id, image_revision })
            }
          />
        </div>
        {error && <FeedbackToast message={error} />}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={!image || busy}>
            保存版本
          </Button>
          {onCancel && (
            <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
              取消
            </Button>
          )}
        </div>
      </FieldSet>
    </form>
  );
}
