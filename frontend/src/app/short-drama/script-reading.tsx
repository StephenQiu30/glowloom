"use client";

import { memo, useEffect, useState } from "react";
import { MarkdownContent } from "@/components/canvas-editor/runtime/components/editor/markdown-content.tsx";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import styles from "./script-reading.module.css";

export const ScriptReading = memo(function ScriptReading({
  text,
  markdown = true,
}: {
  text: string;
  markdown?: boolean;
}) {
  return (
    <article className={styles.paper} aria-label="剧本阅读">
      {markdown ? (
        <MarkdownContent value={text} />
      ) : (
        <p className="whitespace-pre-wrap">{text}</p>
      )}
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
  if (text === undefined) return <p role="status">正在读取剧本…</p>;
  if (!text?.trim())
    return <p role="alert">无法预览，请检查文件内容及编码。</p>;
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
          <span className="truncate">{local ? source.name : "展开阅读"}</span>
          {local && (
            <span className="shrink-0 text-xs text-muted-foreground">预览</span>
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
