"use client";
import { Typeset } from "@/components/ui/typeset";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Images, ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { readProjectImageBytes } from "@/components/canvas/lib/canvas-file-preview";
import { Input } from "@/components/ui/input";

const ProjectAssetDialog = dynamic(() =>
  import("@/components/media/project-asset-dialog").then(
    (m) => m.ProjectAssetDialog,
  ),
);

export type StageReference = { blob: Blob; url: string; name: string };
async function prepareReference(file: Blob) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 20 * 1024 * 1024
  )
    throw new Error("请选择 20 MB 以内的 JPG、PNG 或 WebP 图片");
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 640 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法处理图片");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) =>
          value ? resolve(value) : reject(new Error("无法读取参考图")),
        "image/jpeg",
        0.9,
      ),
    );
  } finally {
    image.close();
  }
}

export function StageReferencePicker({
  reference,
  projectID,
  disabled,
  onChange,
  onLoading,
}: {
  reference: StageReference | null;
  projectID: string;
  disabled: boolean;
  onChange: (image: StageReference | null) => void;
  onLoading: (loading: boolean) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function load(
    name: string,
    get: (signal: AbortSignal) => Promise<Blob>,
  ) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setError("");
    setLoading(true);
    onLoading(true);
    try {
      const file = await get(request.signal);
      request.signal.throwIfAborted();
      const blob = await prepareReference(file);
      if (!request.signal.aborted)
        onChange({ name, blob, url: URL.createObjectURL(blob) });
    } catch (cause) {
      if (!request.signal.aborted)
        setError(
          cause instanceof Error && cause.message.startsWith("请选择")
            ? cause.message
            : "无法读取参考图，请重新选择",
        );
    } finally {
      if (!request.signal.aborted) {
        setLoading(false);
        onLoading(false);
      }
    }
  }
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          className="hidden"
          type="file"
          ref={input}
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.currentTarget.value = "";
            if (file) void load(file.name, async () => file);
          }}
        />
        {reference && (
          <div className="flex min-w-0 items-center gap-2">
            <Avatar className="rounded-md">
              <AvatarImage
                src={reference.url}
                alt="搭景参考图"
                className="object-cover"
              />
              <AvatarFallback>
                <Images />
              </AvatarFallback>
            </Avatar>
            <Typeset as="span" className="truncate text-xs">
              {reference.name}
            </Typeset>
            <Button
              aria-label="移除参考图"
              size="icon-xs"
              variant="ghost"
              disabled={disabled || loading}
              onClick={() => {
                setError("");
                onChange(null);
              }}
            >
              <X />
            </Button>
          </div>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || loading}
          onClick={() => input.current?.click()}
        >
          {loading ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <ImagePlus data-icon="inline-start" />
          )}
          {reference ? "替换参考图" : "添加参考图"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || loading}
          onClick={() => setPicking(true)}
        >
          <Images data-icon="inline-start" />
          从素材库选择
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
      {picking && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind="image"
          allowedKinds={["image"]}
          canvasPresentation
          selectionLimit={1}
          confirmLabel="用作参考图"
          onClose={() => setPicking(false)}
          onAdd={async ([asset]) => {
            const id = asset?.id;
            if (!id) throw new Error("请选择一张图片");
            setPicking(false);
            await load(asset.file_name || "项目参考图", (signal) =>
              readProjectImageBytes(
                projectID,
                id,
                asset.revision ? String(asset.revision) : undefined,
                signal,
              ),
            );
          }}
        />
      )}
    </>
  );
}
