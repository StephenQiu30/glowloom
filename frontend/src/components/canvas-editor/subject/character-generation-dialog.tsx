"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, X } from "lucide-react";
import { getMediaPreview } from "@/api/media";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { RichGeneration } from "@/components/generation/rich-generation";
import type { GenerationSeed } from "@/components/generation/generation-input";
import { CharacterReferences, characterDraft } from "./character-references";
import type { ReferenceBinding } from "@/components/generation/prompt-document";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { ComposerSession } from "@/components/generation/composer-session";
import { localCanvasSubjectReference } from "@/components/canvas/lib/canvas-subject-source";
import { subjectSaveMatches } from "./subject-save";
import "./character-studio.css";
import { mediaBinding } from "@/components/generation/reference-source";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import { unifiedSubjectBinding } from "@/components/subjects/unified-reference";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import type {
  CanvasSubjectMedia,
  SubjectLayout,
  CanvasSubjectConfig,
} from "./subject-node-state";

export type CharacterSource =
  | { subject: UnifiedSubject }
  | {
      primary: CanvasSubjectMedia;
      references?: CanvasSubjectMedia[];
      layout?: SubjectLayout;
      pin?: CanvasSubjectConfig;
    };

export function characterSeed(
  source?: CharacterSource,
  localBinding?: ReferenceBinding,
  prompt?: string,
): GenerationSeed {
  const seed: GenerationSeed = {
    creationType: "image",
    capability: "image",
    prompt: prompt ?? "",
  };
  if (!source) return seed;
  const bindings = localBinding
    ? [localBinding]
    : "subject" in source
      ? [unifiedSubjectBinding(source.subject)]
      : [source.primary, ...(source.references ?? [])].map((media) => {
          if (media.binding_id) throw new Error("请先核验画布主体版本");
          return mediaBinding(
            {
              id: media.asset_id,
              revision: media.asset_revision,
              kind: media.kind,
            },
            "reference_" + media.kind,
          );
        });
  return { ...seed, composer: characterDraft(bindings, prompt) };
}

export function CharacterGenerationDialog({
  client,
  targetID,
  prompt,
  projectID,
  scopeID,
  source,
  onClose,
  onBack,
  onAdopt,
  onUseSource,
}: {
  client: CanvasYjsLiveSession;
  targetID?: string;
  prompt?: string;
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
  const [initial] = useState(() => ({
    source,
    prompt,
    epoch: client.getDocumentEpoch(),
  }));
  const pin =
    initial.source && "pin" in initial.source ? initial.source.pin : undefined;
  const [seed, setSeed] = useState(() =>
    pin ? undefined : characterSeed(initial.source, undefined, initial.prompt),
  );
  const [picking, setPicking] = useState(false);
  const composer = useRef<ComposerSession | null>(null);
  const [locked, setLocked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    if (!pin || !targetID || !current) return;
    const controller = new AbortController();
    const request = context.withSignal(controller.signal);
    function check() {
      if (!request.isCurrent() || client.getDocumentEpoch() !== initial.epoch)
        throw new Error("画布已变化，请重新打开角色造型");
    }
    void client
      .waitForSavedSnapshot(
        check,
        request.signal,
        subjectSaveMatches(client, targetID, { config: pin }),
      )
      .then(({ document }) => {
        check();
        const revision = document.nodes?.find(
          (n) => n.id === targetID,
        )?.input_revision;
        const binding = localCanvasSubjectReference(
          document,
          projectID,
          document.id!,
          targetID,
          revision!,
        );
        setSeed(characterSeed(initial.source, binding, initial.prompt));
      })
      .catch(() => {
        if (request.isCurrent())
          setError("请等待当前主体保存完成后再打开角色造型");
      });
    return () => controller.abort();
  }, [pin, targetID, current, context, client, initial, projectID]);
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
      setLeaving(false);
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
      setLeaving(false);
    }
  }
  if (!current || context.scopeID !== scopeID) return null;
  return (
    <Dialog
      modal={false}
      open
      onOpenChange={(open) => {
        if (!open && !picking) void leave(onClose);
      }}
    >
      {!picking && (
        <div
          aria-hidden
          className="canvas-character-backdrop"
          onPointerDown={(e) => e.stopPropagation()}
        />
      )}
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (picking) event.preventDefault();
        }}
        data-picking={picking}
        showCloseButton={false}
        aria-describedby={undefined}
        className="canvas-character-dialog canvas-character-create"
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
          <svg
            className="canvas-character-silhouette"
            aria-hidden
            viewBox="0 0 80 80"
            fill="currentColor"
          >
            <g transform="rotate(31 40 40)">
              <circle cx="42" cy="10" r="5.1" />
              <path d="M39 14Q40 18 35 18L26 16 19 11 16 7Q14 5 14 9L15 13 24 20 34 24 34 33Q34 37 31 41L28 45 29 53 32 65 30 72Q30 74 33 73L37 69 35 55 35 49 40 45 44 53 44 60 49 72Q52 76 53 72L50 61 51 51 46 38 46 31 48 24 51 31 54 40Q55 44 57 41L56 32 54 24Q52 17 46 18L45 14Z" />
            </g>
          </svg>
          <DialogTitle>创建你的专属角色</DialogTitle>
          {seed ? (
            <RichGeneration
              allowImageLayers={false}
              promptPlaceholder="补充角色外貌、服装或气质描述"
              onComposerSession={(session) => {
                composer.current = session;
              }}
              renderReferenceControls={(options) => (
                <CharacterReferences
                  {...options}
                  client={client}
                  targetID={targetID}
                  scopeID={scopeID}
                  projectID={projectID}
                  getSignal={() => lifetime.current}
                  pin={pin}
                  onPicking={setPicking}
                />
              )}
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
          ) : (
            !error && <Typeset role="status">正在核验主体素材…</Typeset>
          )}
          {source && onUseSource && (
            <Button
              variant="secondary"
              disabled={locked || leaving}
              onClick={() => {
                const draft = composer.current?.snapshot().draft;
                if (
                  !draft ||
                  JSON.stringify(draft.references) ===
                    JSON.stringify(seed?.composer?.references)
                ) {
                  void leave(() => onUseSource(source));
                  return;
                }
                const images = draft.references.flatMap(
                  ({ source: ref, mediaKind }) =>
                    ref.kind === "media" && mediaKind === "image"
                      ? [
                          {
                            asset_id: ref.sourceId,
                            asset_revision: Number(ref.sourceVersion),
                            kind: "image" as const,
                          },
                        ]
                      : [],
                );
                if (
                  !images.length ||
                  images.length !== draft.references.length
                ) {
                  setError("请选择图片或一个固定版本的角色");
                  return;
                }
                const [primary, ...references] = images;
                void leave(() => onUseSource({ primary, references }));
              }}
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
