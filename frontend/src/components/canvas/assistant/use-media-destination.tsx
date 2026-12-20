"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import type {
  AssistantMediaTarget,
  createCanvasAssistantAdoption,
} from "./canvas-assistant-adoption";

type Owner = ReturnType<typeof createCanvasAssistantAdoption>;
type Choice = {
  target: AssistantMediaTarget;
  signal: AbortSignal;
  settle: (action: "new" | "replace" | "cancel") => void;
};

// Capture the target shown to the author, independently of any later selection.
export function useMediaDestination(
  owner: Owner | undefined,
  selection: readonly string[],
  session: string | null | undefined,
) {
  const [choice, setChoice] = useState<Choice>();
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [owner, session],
  );
  const selected = selection.length === 1 ? selection[0] : undefined;
  async function adopt(asset: string, kind: string, revision?: number) {
    if (!owner || active.current) throw new Error("当前画布暂时无法采用结果。");
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    try {
      const target =
        selected && revision ? owner.mediaTarget(selected, kind) : undefined;
      const action = target
        ? await new Promise<"new" | "replace" | "cancel">((resolve) => {
            const stop = () => resolve("cancel");
            signal.addEventListener("abort", stop, { once: true });
            setChoice({
              target,
              signal,
              settle(result) {
                signal.removeEventListener("abort", stop);
                resolve(result);
              },
            });
          })
        : "new";
      if (signal.aborted || action === "cancel") return;
      setChoice(undefined);
      await owner.adoptMedia(
        asset,
        kind,
        revision,
        action === "replace" ? target : undefined,
        signal,
      );
    } finally {
      if (active.current === controller) active.current = null;
      setChoice((old) => (old?.signal === signal ? undefined : old));
    }
  }
  const dialog =
    choice && owner && !choice.signal.aborted ? (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) choice.settle("cancel");
        }}
      >
        <DialogContent className="sm:max-w-sm" data-canvas-shortcuts-ignore>
          <DialogHeader>
            <DialogTitle>采用到画布</DialogTitle>
            <DialogDescription className="break-words">
              可替换「{choice.target.title}」的内容，或保留原节点并新建节点。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => choice.settle("new")}>
              新建节点
            </Button>
            <Button onClick={() => choice.settle("replace")}>
              替换所选节点
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ) : null;
  return { adopt: owner ? adopt : undefined, dialog };
}
