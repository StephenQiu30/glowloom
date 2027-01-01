"use client";

import { Typeset } from "@/components/ui/typeset";
import { memo, useEffect, useState } from "react";
import { MarkdownDocument } from "@/components/ui/assistant-ui/elements/markdown-text";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FieldDescription } from "@/components/ui/field";
import { cn } from "cn";
import styles from "./project-workspace.module.css";

export const ScriptReading = memo(function ScriptReading({
  text,
  markdown = true,
}: {
  text: string;
  markdown?: boolean;
}) {
  return (
    <article
      className={cn(
        "typeset typeset-script mx-auto max-w-200 min-w-0 wrap-anywhere select-text",
        styles.screenplay,
        !markdown && "whitespace-pre-wrap",
      )}
      aria-label="剧本阅读"
    >
      {markdown ? <MarkdownDocument text={text} /> : text}
    </article>
  );
});

function LocalDocument({ file }: { file: File }) {
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    let active = true;
    void file.text().then(
      (value) => {
        if (active) setText(value);
      },
      () => {
        if (active) setText(null);
      },
    );
    return () => {
      active = false;
    };
  }, [file]);
  if (text === undefined)
    return <FieldDescription role="status">正在读取剧本…</FieldDescription>;
  if (!text?.trim())
    return (
      <FieldDescription role="alert">
        无法预览，请检查文件内容及编码。
      </FieldDescription>
    );
  return <ScriptReading text={text} markdown={/\.md$/i.test(file.name)} />;
}

export function ScriptPreview({ source }: { source: File | string }) {
  const local = typeof source !== "string";
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="max-w-full min-w-0"
          title={local ? source.name : undefined}
        >
          <Typeset as="span" className="truncate">
            {local ? source.name : "展开阅读"}
          </Typeset>
          {local && (
            <Typeset as="span" variant="caption" className="shrink-0">
              预览
            </Typeset>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="block max-h-[90dvh] overflow-y-hidden p-0 sm:max-w-[min(90vw,904px)]"
      >
        <DialogTitle className="sr-only">剧本预览</DialogTitle>
        <div
          role="region"
          aria-label="剧本全文"
          tabIndex={0}
          className="max-h-[90dvh] overflow-y-auto overscroll-contain px-6 py-10 sm:px-12"
        >
          {local ? (
            <LocalDocument file={source} />
          ) : (
            <ScriptReading text={source} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
