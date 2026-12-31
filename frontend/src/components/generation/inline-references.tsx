"use client";
import { Typeset } from "@/components/ui/typeset";
import { useLayoutEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { CanvasMentionIcon } from "./canvas-mention-label";
import type { CanvasMentionContext } from "./reference-source";

import { Pencil, ImageIcon, Video, AudioLines, FileText } from "lucide-react";
import {
  HoverCard,
  HoverCardTrigger,
  HoverCardContent,
} from "@/components/ui/hover-card";
import { Button } from "@/components/ui/button";
import { UnifiedSubjectMedia } from "../subjects/unified-media";
import { unifiedReferencePreview } from "../subjects/unified-reference";
import { ProjectMediaPreview } from "../media/project-media";
import type { ComposerSession } from "./composer-session";
import {
  referenceLabel,
  type PromptDraft,
  type ReferenceBinding,
} from "./prompt-document";

type Props = {
  session: ComposerSession;
  canvasMentions?: CanvasMentionContext;
  draft: PromptDraft;
  projectID: string;
  scopeID?: string;
  authorized: boolean;
  names: Record<string, string>;
  files: ReadonlyMap<string, File>;
  onDetails: (id: string) => void;
};

// Keep previews in the app's authorization context, outside the persisted ProseMirror document.
export function InlineReferences(props: Props) {
  const { session, draft } = props;
  const [slots, setSlots] = useState<
    { slot: HTMLElement; id: string; canvas: boolean }[]
  >([]);
  useLayoutEffect(() => {
    const editor = session.editor;
    function sync() {
      if (editor.isDestroyed) return;
      const next: typeof slots = [];
      editor.state.doc.descendants((node, pos) => {
        const canvas = node.type.name === "canvasNode";
        if (!canvas && node.type.name !== "reference") return;
        const dom = editor.view.nodeDOM(pos);
        const slot =
          dom instanceof HTMLElement &&
          dom.querySelector<HTMLElement>(
            canvas ? "[data-canvas-mention-icon]" : "[data-reference-slot]",
          );
        const id = canvas ? node.attrs.nodeID : node.attrs.referenceId;
        if (slot) next.push({ slot, id, canvas });
      });
      setSlots((old) =>
        old.length === next.length &&
        old.every((s, i) => s.slot === next[i].slot && s.id === next[i].id)
          ? old
          : next,
      );
    }
    sync();
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [session, draft]);
  return slots.map(({ id, slot, canvas }, i) => {
    if (canvas) {
      const node = props.canvasMentions?.nodes.find((n) => n.id === id);
      return createPortal(
        <CanvasMentionIcon kind={node?.kind} />,
        slot,
        "canvas:" + id + ":" + i,
      );
    }
    const item = draft.references.find((r) => r.id === id);
    if (!item || session.referencePending(id)) return null;
    return createPortal(
      <InlineReference {...props} item={item} file={props.files.get(id)} />,
      slot,
      id + ":" + i,
    );
  });
}

function InlineReference({
  item,
  file,
  authorized,
  scopeID,
  projectID,
  names,
  draft,
  onDetails,
}: Props & { item: ReferenceBinding; file?: File }) {
  const { source, mediaKind: kind, id } = item;
  const name =
    (source.kind === "pending_upload"
      ? file?.name
      : source.kind === "media"
        ? names[source.sourceId + ":" + source.sourceVersion]
        : source.description.split("：")[0]) ||
    referenceLabel(draft.labelState, id);
  const subject = unifiedReferencePreview(item);
  const Icon = {
    image: ImageIcon,
    video: Video,
    audio: AudioLines,
    document: FileText,
  }[kind];
  function preview() {
    if (kind === "image" || kind === "video") {
      if (source.kind === "pending_upload" && file)
        return <LocalImage file={file} />;
      if (authorized && subject)
        return (
          <UnifiedSubjectMedia scopeID={scopeID} media={subject} label={name} />
        );
      if (authorized && source.kind === "media")
        return (
          <ProjectMediaPreview
            projectID={projectID}
            id={source.sourceId}
            revision={Number(source.sourceVersion)}
            kind={kind}
            compact
            fit="cover"
          />
        );
    }
    return <Icon className="size-1/3 max-w-10" />;
  }
  return (
    <HoverCard openDelay={180} closeDelay={180}>
      <HoverCardTrigger asChild>
        <span className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 align-middle text-sm leading-6 text-foreground/85 hover:bg-foreground/5 data-[state=open]:bg-foreground/5">
          <span
            aria-hidden
            className="relative grid size-4 shrink-0 place-items-center overflow-hidden rounded-sm bg-muted [&_[role=status]]:min-h-0 [&_[role=status]_span]:hidden [&_img]:object-cover! [&_svg]:size-3.5 [&_video]:object-cover!"
          >
            {preview()}
          </span>
          <Typeset as="span" className="max-w-56 truncate">
            {name}
          </Typeset>
        </span>
      </HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className="relative grid aspect-square w-[min(180px,calc(100vw-24px))] place-items-center overflow-hidden rounded-2xl bg-popover p-0 shadow-xl ring-0 [&_img]:object-cover! [&_video]:object-cover!"
        onClick={(e) => e.stopPropagation()}
      >
        {preview()}
        <div className="absolute inset-x-0 top-0 flex items-center gap-1 bg-linear-to-b from-black/60 to-transparent px-3 pt-2 pb-6 text-white">
          <Typeset
            as="span"
            className="min-w-0 flex-1 truncate text-xs font-medium"
            title={name}
          >
            {name}
          </Typeset>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`查看参考详情：${name}`}
            onClick={() => onDetails(id)}
          >
            <Pencil />
          </Button>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
export function LocalImage({ file }: { file: File }) {
  const localPreview = useCallback(
    (element: HTMLSpanElement | null) => {
      if (!element || !file || !URL.createObjectURL) return;
      const url = URL.createObjectURL(file);
      element.style.backgroundImage = 'url("' + url + '")';
      return () => URL.revokeObjectURL(url);
    },
    [file],
  );
  return (
    <span
      ref={localPreview}
      role="img"
      aria-label={file.name}
      className="absolute inset-0 bg-cover bg-center"
    />
  );
}
