"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { getMediaPreview } from "@/api/media";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { RichGeneration } from "@/components/generation/rich-generation";
import type { GenerationSeed } from "@/components/generation/generation-input";
import {
  emptyPromptDraft,
  labelKind,
} from "@/components/generation/prompt-document";
import { mediaBinding } from "@/components/generation/reference-source";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import { unifiedSubjectBinding } from "@/components/subjects/unified-reference";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import type { CanvasSubjectMedia } from "./subject-node-state";

export type CharacterSource =
  { subject: UnifiedSubject } | { primary: CanvasSubjectMedia };

function characterSeed(source?: CharacterSource): GenerationSeed {
  const seed: GenerationSeed = {
    creationType: "image",
    capability: "image",
    prompt: "",
  };
  if (!source) return seed;
  const composer = emptyPromptDraft();
  const reference =
    "subject" in source
      ? unifiedSubjectBinding(source.subject)
      : mediaBinding(
          {
            id: source.primary.asset_id,
            revision: source.primary.asset_revision,
            kind: source.primary.kind,
          },
          "reference_" + source.primary.kind,
        );
  composer.references.push(reference);
  const kind = labelKind(reference);
  composer.labelState.highWater[kind] = 1;
  composer.labelState.allocations[reference.id] = {
    labelKind: kind,
    ordinal: 1,
  };
  composer.document.content[0].content = [
    { type: "reference", attrs: { referenceId: reference.id } },
  ];
  return { ...seed, composer };
}

export function CharacterGenerationDialog({
  projectID,
  scopeID,
  source,
  onClose,
  onBack,
  onAdopt,
  onUseSource,
}: {
  projectID: string;
  scopeID: string;
  source?: CharacterSource;
  onUseSource?: (source: CharacterSource) => void;
  onBack?: () => void;
  onClose: () => void;
  onAdopt: (asset: API.AssetSummary) => void | Promise<void>;
}) {
  const { context, current, lifetime } = useRequestDialogContext(
    onClose,
    scopeID,
  );
  const [seed] = useState(() => characterSeed(source));
  const [locked, setLocked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const busy = useRef(false);
  const title = source ? "角色造型" : "创建你的专属角色";
  useEffect(() => {
    if (!locked) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [locked]);
  async function leave(close: () => void) {
    const signal = lifetime.current;
    if (
      locked ||
      busy.current ||
      !signal ||
      signal.aborted ||
      !context.isCurrent()
    )
      return;
    busy.current = true;
    setLeaving(true);
    setError("");
    try {
      if (guard.current && !(await guard.current()))
        throw new Error("草稿保存尚未确认，请重试");
      if (context.isCurrent() && !signal.aborted) close();
    } catch (cause) {
      if (context.isCurrent() && !signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "草稿保存尚未确认，请重试",
        );
    } finally {
      busy.current = false;
      if (!signal.aborted && context.isCurrent()) setLeaving(false);
    }
  }
  async function adopt(id: string, kind: string) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || busy.current || !context.isCurrent())
      return;
    if (kind !== "image") throw new Error("请选择生成的角色图片");
    busy.current = true;
    setLeaving(true);
    try {
      const preview = await getMediaPreview(
        { pid: projectID, asset_id: id },
        { signal },
      );
      if (signal.aborted || !context.isCurrent()) return;
      const asset = preview.asset;
      if (
        !asset ||
        asset.id !== id ||
        asset.kind !== kind ||
        asset.project_id !== projectID
      )
        throw new Error("生成图片已失效，请重新选择");
      await onAdopt(asset);
    } finally {
      busy.current = false;
      if (!signal.aborted && context.isCurrent()) setLeaving(false);
    }
  }
  if (!current || context.scopeID !== scopeID) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void leave(onClose);
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="canvas-character-dialog"
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <header>
          {onBack && (
            <Button
              variant="ghost"
              disabled={locked || leaving}
              onClick={() => void leave(onBack)}
            >
              <ChevronLeft />
              返回
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto"
            aria-label="关闭"
            disabled={locked || leaving}
            onClick={() => void leave(onClose)}
          >
            <X />
          </Button>
        </header>
        <section className="canvas-character-generation">
          <DialogTitle>{title}</DialogTitle>
          <RichGeneration
            projectID={projectID}
            seed={seed}
            presentation="home"
            reviewQuote
            onLock={setLocked}
            onCloseGuard={(fn) => {
              guard.current = fn;
            }}
            onAdopt={adopt}
            adoptLabel="添加到主体"
          />
          {source && onUseSource && (
            <Button
              variant="secondary"
              disabled={locked || leaving}
              onClick={() => void leave(() => onUseSource(source))}
            >
              添加到画布
            </Button>
          )}
          {error && <FeedbackToast message={error} />}
        </section>
      </DialogContent>
    </Dialog>
  );
}
