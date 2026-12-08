"use client";

/**
 * Adapted from the shadcn registry item @qrdx/qr-code-share-dialog.
 * MIT License
 *
 * Copyright (c) 2025-2026 Ritesh Bucha and QRdx contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { toast } from "@/components/feedback/notification";
import { Download, Share2 } from "lucide-react";
import dynamic from "next/dynamic";

import { type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { ShareLinkField } from "@/components/share-link-field";

const QRCode = dynamic(() => import("qrdx").then((m) => m.QRCode), {
  ssr: false,
});

/** qrdx style options: colors, gradients, patterns, logo, frame. */
export type QrCodeStyle = Omit<ComponentProps<typeof QRCode>, "value" | "size">;

export interface QrCodeShareDialogProps extends Omit<
  ComponentProps<typeof Dialog>,
  "children"
> {
  /** The link to share. It is encoded in the QR code. */
  url?: string;
  /** Shown while a link is being issued or when issuance needs retry. */
  fallback?: ReactNode;
  /** Additional actions for the resource shown in this dialog. */
  actions?: ReactNode;
  linkLabel?: string;
  /**
   * Dialog title.
   */
  title?: string;
  /**
   * Text under the title.
   */
  description?: ReactNode;
  /** Custom trigger element. Defaults to a "Share" button. */
  children?: ReactNode;
  /**
   * Width and height of the code in pixels.
   * @default 200
   */
  size?: number;
  /** qrdx style options for the code. */
  qr?: QrCodeStyle;
  /**
   * File name for the PNG download, without extension.
   * @default "qr-code"
   */
  filename?: string;
}

export function QrCodeShareCard({
  url,
  title,
  size = 200,
  qr,
  filename = "qr-code",
  linkLabel,
  qrLabel = "分享二维码",
  appearance = "default",
  actionLayout = "text",
  actions,
}: {
  url: string;
  title: string;
  size?: number;
  qr?: QrCodeStyle;
  filename?: string;
  linkLabel?: string;
  qrLabel?: string;
  appearance?: ComponentProps<typeof Card>["appearance"];
  actionLayout?: "text" | "icons";
  actions?: ReactNode;
}) {
  const showIcons = actionLayout === "icons";
  const canShare =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function downloadPng() {
    if (!url) return;
    // getQRData lays a logo out for 1024px, the size of this file.
    try {
      const { downloadQRCode, getQRData } = await import("qrdx");
      await downloadQRCode(getQRData({ margin: 4, ...qr, value: url }), {
        format: "png",
        size: { width: 1024, height: 1024 },
        filename: `${filename}.png`,
      });
    } catch {
      toast.error("二维码下载失败，请重试");
    }
  }

  async function share() {
    try {
      await navigator.share({ title, url });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        toast.error("系统分享暂时不可用，可复制链接");
    }
  }

  return (
    <Card size="sm" appearance={appearance}>
      <CardContent className="flex flex-col items-center gap-3">
        <div
          aria-label={qrLabel}
          className={
            appearance === "plain"
              ? "overflow-hidden rounded-lg"
              : "overflow-hidden rounded-lg border"
          }
          role="img"
          style={{ width: size, height: size }}
        >
          <QRCode margin={4} {...qr} size={size} value={url} />
        </div>
        {!showIcons && <ShareLinkField url={url} label={linkLabel} />}
      </CardContent>
      <CardFooter
        className={
          showIcons
            ? "flex-col items-stretch gap-2"
            : "flex-wrap justify-center gap-2"
        }
      >
        {showIcons ? (
          <ShareLinkField
            url={url}
            label={linkLabel}
            iconActions={
              <>
                <IconAction
                  icon={Download}
                  label="下载二维码"
                  onClick={downloadPng}
                />
                {canShare && (
                  <IconAction icon={Share2} label="系统分享" onClick={share} />
                )}
                {actions}
              </>
            }
          />
        ) : (
          <>
            <Button
              onClick={downloadPng}
              type="button"
              variant={appearance === "plain" ? "ghost" : "outline"}
            >
              <Download data-icon="inline-start" aria-hidden="true" />
              下载二维码
            </Button>
            {canShare ? (
              <Button
                onClick={share}
                type="button"
                variant={appearance === "plain" ? "ghost" : "default"}
              >
                <Share2 data-icon="inline-start" aria-hidden="true" />
                系统分享
              </Button>
            ) : null}
            {actions}
          </>
        )}
      </CardFooter>
    </Card>
  );
}

export function QrCodeShareDialog({
  url,
  fallback,
  actions,
  linkLabel,
  title = "分享链接",
  description = "扫码或复制链接即可查看。",
  children,
  size = 200,
  qr,
  filename = "qr-code",
  ...props
}: QrCodeShareDialogProps) {
  return (
    <Dialog {...props}>
      <DialogTrigger asChild>
        {children ?? (
          <Button variant="outline">
            <Share2 aria-hidden="true" />
            分享
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-sm"
        data-canvas-shortcuts-ignore
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {url ? (
          <QrCodeShareCard
            url={url}
            title={title}
            size={size}
            qr={qr}
            filename={filename}
            linkLabel={linkLabel}
          />
        ) : (
          fallback
        )}
        {actions}
      </DialogContent>
    </Dialog>
  );
}
