"use client";
import { useEffect, useRef } from "react";
import { getScopeGeneration, getSessionGeneration } from "@/lib/request";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import {
  LibraryPickerContent,
  canvasAssetPayload,
} from "./library-picker-content";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
type FixedReference = {
  fileId?: string;
  fileVersion?: string;
  publicAssetId?: string;
  publicRevision?: string;
};
export type InsertAssetPayload =
  | { kind: "subject"; subject: UnifiedSubject }
  | { kind: "text"; content: string; title: string }
  | (FixedReference & {
      kind: "image";
      dataUrl: string;
      width?: number;
      height?: number;
      title: string;
      storageKey?: string;
    })
  | (FixedReference & {
      kind: "video";
      url: string;
      title: string;
      storageKey?: string;
      width?: number;
      height?: number;
    })
  | (FixedReference & { kind: "audio"; url: string; title: string });

type Props = {
  projectId?: string;
  getDocumentEpoch?: () => string | null;
  open: boolean;
  defaultTab?: string;
  initialUpload?: boolean;
  kinds?: readonly string[];
  confirmLabel?: string;
  onInsert: (payloads: readonly InsertAssetPayload[]) => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  sourceFile?: File;
  sourceFiles?: readonly File[];
  onSourceFilesComplete?: () => void;
};
export function AssetPickerModal({
  open,
  initialUpload,
  projectId,
  getDocumentEpoch,
  onInsert,
  onClose,
  onCloseAutoFocus,
  kinds,
  confirmLabel,
  sourceFile,
  sourceFiles,
  onSourceFilesComplete,
}: Props) {
  const epochReader = useRef(getDocumentEpoch);
  useEffect(() => {
    epochReader.current = getDocumentEpoch;
  }, [getDocumentEpoch]);
  const opened = useRef<{
    active: boolean;
    projectID?: string;
    epoch: string | null | undefined;
    scope: number;
    session: number;
  }>({ active: false, epoch: undefined, scope: 0, session: 0 });
  useEffect(() => {
    opened.current = {
      active: open,
      projectID: projectId,
      epoch: epochReader.current?.(),
      scope: getScopeGeneration(),
      session: getSessionGeneration(),
    };
    return () => {
      opened.current.active = false;
    };
  }, [open, projectId]);
  function stillCurrent() {
    const snapshot = opened.current;
    return (
      snapshot.active &&
      snapshot.projectID === projectId &&
      (!epochReader.current || snapshot.epoch !== null) &&
      snapshot.epoch === epochReader.current?.() &&
      snapshot.scope === getScopeGeneration() &&
      snapshot.session === getSessionGeneration()
    );
  }
  if (!open) return null;
  if (projectId && !sourceFile && !sourceFiles?.length) {
    return (
      <ProjectAssetDialog
        key={projectId}
        projectID={projectId}
        initialKind={kinds?.[0] ?? "image"}
        allowedKinds={kinds ?? ["image", "video", "audio", "document"]}
        browseSources={!kinds}
        onUnifiedSubject={
          kinds
            ? undefined
            : async (subject) => {
                if (!stillCurrent())
                  throw new Error(
                    "画布或创作空间已变化，请关闭选择器后重新添加。",
                  );
                onInsert([{ kind: "subject", subject }]);
                onClose();
              }
        }
        selectionLimit={kinds ? 1 : undefined}
        confirmLabel={confirmLabel ?? (kinds ? "替换素材" : undefined)}
        initialUpload={initialUpload}
        canvasPresentation
        onClose={onClose}
        onCloseAutoFocus={onCloseAutoFocus}
        onAdd={(assets, urls) => {
          if (!stillCurrent())
            throw new Error("画布或创作空间已变化，请关闭选择器后重新添加。");
          const payloads = assets.map((asset) =>
            canvasAssetPayload(asset, urls?.get(asset.id!)),
          );
          onInsert(payloads);
          onClose();
        }}
      />
    );
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        className="dialog-canvas flex h-[min(37.5rem,calc(100dvh-2rem))] w-full flex-col overflow-hidden [@media(max-height:600px)]:gap-2"
      >
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>选择素材</DialogTitle>
        </DialogHeader>
        <LibraryPickerContent
          key={projectId ?? "standalone"}
          projectId={projectId}
          contained
          insertOnUpload
          onInsert={(batch) => {
            if (!stillCurrent())
              throw new Error("画布或创作空间已变化，请关闭选择器后重新添加。");
            onInsert(batch);
          }}
          kinds={kinds}
          sourceFile={sourceFile}
          sourceFiles={sourceFiles}
          onSourceFilesComplete={onSourceFilesComplete}
        />
      </DialogContent>
    </Dialog>
  );
}
