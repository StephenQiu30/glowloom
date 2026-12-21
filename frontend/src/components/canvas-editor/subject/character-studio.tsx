"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { Contact, FolderOpen, Search, Upload, X } from "lucide-react";
import { getSubjectVersion } from "@/api/subjects";
import { requireCanvasSubjectVersion } from "@/components/canvas/lib/canvas-subject-source";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import {
  selectedSubjectMedia,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import { useSubjectPage } from "@/components/subjects/use-subject-page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import type { LibraryCreation } from "../types/canvas-document-integration";
import { CanvasSubjectImport } from "./canvas-subject-import";
import {
  CharacterGenerationDialog,
  type CharacterSource,
} from "./character-generation-dialog";
import { projectSubjectMedia } from "./subject-node-state";

type Stage =
  "library" | "subject" | "assets" | "upload" | { source?: CharacterSource };

export function CharacterStudio({
  client,
  actorID,
  scopeID,
  projectID,
  onCreate,
  onClose,
}: {
  client: CanvasYjsLiveSession;
  actorID: string;
  scopeID: string;
  projectID: string;
  onCreate: (request: LibraryCreation) => boolean;
  onClose: () => void;
}) {
  const { context, current, lifetime } = useRequestDialogContext(
    onClose,
    scopeID,
  );
  const [epoch] = useState(client.getDocumentEpoch);
  const [stage, setStage] = useState<Stage>("library");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const choosing = useRef(false);
  const listing = useSubjectPage(context, {
    actorID,
    scopeID,
    query: query.trim(),
    type: "character",
    page,
    debounceMs: 200,
    enabled: current && stage === "library",
  });
  function checkOwner() {
    if (
      !lifetime.current ||
      lifetime.current.aborted ||
      !context.isCurrent() ||
      !epoch ||
      client.getDocumentEpoch() !== epoch ||
      !client.getSnapshot().writable ||
      client.getSnapshot().migration
    )
      throw new Error("画布或空间已变化，请重新打开角色造型室");
  }
  function create(source: CharacterSource) {
    checkOwner();
    const request: LibraryCreation = {
      type: "subject",
      entryID: crypto.randomUUID(),
      ...("subject" in source
        ? {
            title: source.subject.name,
            media: { kind: "subject", subject: source.subject },
          }
        : { primary: source.primary }),
    };
    if (!onCreate(request)) throw new Error("添加主体失败，请重试");
    onClose();
  }
  async function selectLibraryCharacter(subject: UnifiedSubject) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || choosing.current) return;
    choosing.current = true;
    setLoading(true);
    setError("");
    try {
      checkOwner();
      const pin = { subject_id: subject.id, version_id: subject.version_id };
      const value = await getSubjectVersion(
        { id: subject.id, version: subject.version_id },
        { signal },
      );
      if (signal.aborted) return;
      checkOwner();
      setStage({
        source: { subject: requireCanvasSubjectVersion(value, scopeID, pin) },
      });
    } catch (cause) {
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : "角色已不可用");
    } finally {
      choosing.current = false;
      if (!signal.aborted) setLoading(false);
    }
  }
  const back = () => setStage("library");
  if (!current || context.scopeID !== scopeID) return null;
  if (stage === "subject")
    return (
      <CanvasSubjectImport
        client={client}
        actorID={actorID}
        scopeID={scopeID}
        onClose={back}
        onChoose={(subject) => {
          checkOwner();
          setStage({ source: { subject } });
        }}
      />
    );
  if (stage === "assets" || stage === "upload")
    return (
      <ProjectAssetDialog
        projectID={projectID}
        initialKind="image"
        allowedKinds={["image", "video"]}
        selectionLimit={1}
        initialUpload={stage === "upload"}
        canvasPresentation
        confirmLabel="确认"
        onClose={back}
        onAdd={(assets) => {
          checkOwner();
          const primary = projectSubjectMedia(assets[0], projectID);
          if (primary.kind === "audio") throw new Error("请选择图片或视频");
          setStage({ source: { primary } });
        }}
      />
    );
  if (typeof stage === "object")
    return (
      <CharacterGenerationDialog
        projectID={projectID}
        scopeID={scopeID}
        onClose={onClose}
        onBack={back}
        source={stage.source}
        onUseSource={create}
        onAdopt={(asset) =>
          create({ primary: projectSubjectMedia(asset, projectID) })
        }
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent
        className="canvas-character-dialog"
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          // Opening the studio should not start a search or summon the touch keyboard.
          if (event.currentTarget instanceof HTMLElement) {
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
      >
        <header>
          <DialogTitle>角色造型室</DialogTitle>
          <div className="canvas-subject-search">
            <Search aria-hidden />
            <Input
              aria-label="搜索"
              placeholder="搜索"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭"
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <section className="canvas-character-library">
          <h3>我的角色库</h3>
          {!query && (
            <div className="canvas-character-intro">
              <div className="canvas-character-portraits" aria-hidden>
                {[
                  "video-remake",
                  "digital-human",
                  "video-partial-reshoot",
                  "image-generation",
                ].map((name) => (
                  <span key={name}>
                    <Image
                      unoptimized
                      alt=""
                      src={`/design/tools/${name}.webp`}
                      fill
                      sizes="(max-width: 740px) 0px, 168px"
                      draggable={false}
                    />
                  </span>
                ))}
              </div>
              <h2>角色造型</h2>
              <p>从面容、体态到发型穿搭，自由塑造独一无二的角色形象</p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={loading} onClick={() => setStage({})}>
                  生成新角色
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button disabled={loading} variant="secondary">
                      导入已有素材
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="canvas-subject-add-menu"
                  >
                    <DropdownMenuItem onSelect={() => setStage("subject")}>
                      <Contact />
                      导入主体
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setStage("assets")}>
                      <FolderOpen />
                      从资产库选择
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setStage("upload")}>
                      <Upload />
                      本地添加
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          )}
          {listing.loading && <p role="status">正在读取角色…</p>}
          {listing.failure && <p role="alert">暂时无法读取角色库</p>}
          {query && listing.page?.total === 0 && (
            <p role="status">没有找到相关角色</p>
          )}
          <div className="canvas-character-grid">
            {listing.page?.items.map((subject) => (
              <Button
                key={subject.id}
                variant="ghost"
                disabled={loading}
                onClick={() => void selectLibraryCharacter(subject)}
              >
                <span aria-hidden>
                  <UnifiedSubjectMedia
                    scopeID={scopeID}
                    media={selectedSubjectMedia(subject, subject.primary)}
                    label={subject.name}
                  />
                </span>
                <span className="w-full truncate text-left">
                  {subject.name}
                </span>
              </Button>
            ))}
          </div>
          {listing.page && listing.page.total > listing.page.page_size && (
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </Button>
              <Button
                variant="ghost"
                disabled={page * listing.page.page_size >= listing.page.total}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </Button>
            </div>
          )}
          {error && <FeedbackToast message={error} />}
        </section>
      </DialogContent>
    </Dialog>
  );
}
