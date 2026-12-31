"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { Contact, FolderOpen, Search, Upload, X, Sparkles } from "lucide-react";
import { getSubjectVersion } from "@/api/subjects";
import { requireCanvasSubjectVersion } from "@/components/canvas/lib/canvas-subject-source";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import { type UnifiedSubject } from "@/components/subjects/unified-contracts";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import type { LibraryCreation } from "../types/canvas-document-integration";
import { CanvasSubjectImport } from "./canvas-subject-import";
import {
  CharacterGenerationDialog,
  type CharacterSource,
} from "./character-generation-dialog";
import {
  projectSubjectMedia,
  SUBJECT_REFERENCE_LIMIT,
} from "./subject-node-state";
import {
  CharacterTemplates,
  CharacterCard,
  CharacterDetail,
  NewCharacterTile,
  isLibraryRole,
  type RoleAction,
  type StudioRole,
} from "./character-gallery";
import {
  CharacterCommandDialog,
  type CharacterCommand,
} from "./character-command";
import {
  templateImage,
  characterTemplates,
  type CharacterTemplate,
} from "./character-templates";
import {
  importCharacterFiles,
  templateFiles,
  type CharacterUpload,
} from "./character-materials";
import {
  confirmCharacterPlacement,
  type CharacterPlacement,
} from "./character-placement";
import "./character-studio.css";
import { LoadingState } from "@/components/layout/loading-state";

const CharacterEditor = dynamic(
  () => import("./character-editor").then((m) => m.CharacterEditor),
  { loading: () => <LoadingState className="p-4">正在打开精修…</LoadingState> },
);
type Stage =
  | "library"
  | "subject"
  | "assets"
  | "upload"
  | { kind: "compose"; source?: CharacterSource }
  | { kind: "detail" | "edit"; role: StudioRole }
  | { kind: "command"; action: CharacterCommand; role: UnifiedSubject };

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
  const closeStale = useEffectEvent(onClose);
  // A different document must never inherit a suspended editing session.
  const validEpoch = !!epoch && client.getDocumentEpoch() === epoch;
  useEffect(() => {
    if (!validEpoch) closeStale();
  }, [validEpoch]);
  const [stage, setStage] = useState<Stage>("library");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const choosing = useRef(false);
  const uploads = useRef(new Map<string, CharacterUpload[]>());
  const applied = useRef<CharacterPlacement | null>(null);
  const listing = useSubjectPage(context, {
    actorID,
    scopeID,
    query: query.trim(),
    type: "character",
    page,
    revision,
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
  function move(next: Stage) {
    setError("");
    setReview(false);
    setReviewed(false);
    setSubmitted(false);
    applied.current = null;
    setStage(next);
  }
  const back = () => move("library");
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
        : {
            primary: source.primary,
            references: source.references,
            layout: source.layout,
          }),
    };
    if (!onCreate(request)) throw new Error("添加主体失败，请重试");
    onClose();
  }
  async function guarded(run: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || choosing.current) return;
    choosing.current = true;
    setLoading(true);
    setError("");
    try {
      checkOwner();
      await run(signal);
    } catch (cause) {
      if (!signal.aborted && context.isCurrent())
        setError(cause instanceof Error ? cause.message : "角色已不可用");
    } finally {
      choosing.current = false;
      // Activity preserves this state across a brief canvas reconnect.
      setLoading(false);
    }
  }
  function addTemplate(role: CharacterTemplate) {
    if (!reviewed) {
      setReview(true);
      return;
    }
    void guarded(async (signal) => {
      if (!applied.current) {
        const files =
          uploads.current.get(role.id) ?? (await templateFiles(role, signal));
        signal.throwIfAborted();
        uploads.current.set(role.id, files);
        const character = await importCharacterFiles(
          projectID,
          files,
          reviewed,
          signal,
          checkOwner,
        );
        signal.throwIfAborted();
        checkOwner();
        const id = crypto.randomUUID();
        if (
          !onCreate({
            type: "subject",
            title: role.name,
            entryID: id,
            character,
          })
        )
          throw new Error("素材已上传，画布未接收角色，请重试");
        applied.current = {
          id,
          title: role.name,
          assets: character.map(({ asset }) => ({
            id: asset.id,
            revision: asset.revision,
          })),
        };
        setSubmitted(true);
      }
      await confirmCharacterPlacement(
        client,
        applied.current,
        checkOwner,
        signal,
      );
      if (!signal.aborted) onClose();
    });
  }
  function act(role: StudioRole, action: RoleAction) {
    if (!isLibraryRole(role)) {
      if (action === "add" && stage !== "library") {
        addTemplate(role);
        return;
      }
      move({ kind: action === "edit" ? "edit" : "detail", role });
      if (action === "add") setReview(true);
      return;
    }
    void guarded(async (signal) => {
      const pin = { subject_id: role.id, version_id: role.version_id };
      const value = await getSubjectVersion(
        { id: role.id, version: role.version_id },
        { signal },
      );
      signal.throwIfAborted();
      checkOwner();
      const subject = requireCanvasSubjectVersion(value, scopeID, pin);
      if (action === "add") create({ subject });
      else if (action === "view" || action === "edit")
        move({ kind: action === "view" ? "detail" : "edit", role: subject });
      else if (action === "compose")
        move({ kind: "compose", source: { subject } });
      else move({ kind: "command", action, role: subject });
    });
  }
  const saved = (subject?: UnifiedSubject) => {
    refresh((r) => r + 1);
    if (subject) move({ kind: "detail", role: subject });
    else back();
  };
  if (!current || !validEpoch || context.scopeID !== scopeID) return null;
  if (stage === "subject")
    return (
      <CanvasSubjectImport
        client={client}
        actorID={actorID}
        scopeID={scopeID}
        onClose={back}
        onChoose={(subject) => {
          checkOwner();
          move({ kind: "compose", source: { subject } });
        }}
      />
    );
  if (stage === "assets" || stage === "upload")
    return (
      <ProjectAssetDialog
        projectID={projectID}
        initialKind="image"
        allowedKinds={["image"]}
        selectionLimit={1 + SUBJECT_REFERENCE_LIMIT}
        initialUpload={stage === "upload"}
        canvasPresentation
        confirmLabel="添加参考"
        onClose={back}
        onAdd={(assets) => {
          checkOwner();
          const [primary, ...references] = assets.map((asset) =>
            projectSubjectMedia(asset, projectID),
          );
          if (
            !primary ||
            references.length > SUBJECT_REFERENCE_LIMIT ||
            assets.some((a) => a.kind !== "image")
          )
            throw new Error("请选择 1 至 4 张图片");
          move({
            kind: "compose",
            source: {
              primary,
              references,
              layout: {
                primary: assets[0],
                references: assets.slice(1).map(({ id, width, height }) => ({
                  asset_id: id!,
                  width,
                  height,
                })),
              },
            },
          });
        }}
      />
    );
  if (typeof stage === "object") {
    if (stage.kind === "command")
      return (
        <CharacterCommandDialog
          subject={stage.role}
          action={stage.action}
          client={client}
          checkOwner={checkOwner}
          onClose={back}
          onDone={saved}
        />
      );
    if (stage.kind === "compose")
      return (
        <CharacterGenerationDialog
          client={client}
          projectID={projectID}
          scopeID={scopeID}
          onClose={onClose}
          onBack={back}
          source={stage.source}
          onUseSource={create}
          onAdopt={(asset) =>
            create({
              primary: projectSubjectMedia(asset, projectID),
              layout: { primary: asset },
            })
          }
        />
      );
    if (stage.kind === "edit")
      return (
        <CharacterEditor
          client={client}
          actorID={actorID}
          projectID={projectID}
          scopeID={scopeID}
          role={stage.role}
          checkOwner={checkOwner}
          onBack={() => move({ kind: "detail", role: stage.role })}
          onClose={onClose}
          onSaved={saved}
        />
      );
    return (
      <CharacterDetail
        role={stage.role}
        disabled={loading}
        submitted={submitted}
        onAction={act}
        onClose={onClose}
        onBack={back}
      >
        {review && !submitted && (
          <Label className="canvas-character-review">
            <Checkbox
              disabled={loading}
              checked={reviewed}
              onCheckedChange={(state) => setReviewed(state === true)}
            />
            我有使用权限，且无待授权真人内容。
          </Label>
        )}
        {loading && (
          <Typeset role="status">
            {submitted ? "正在确认画布保存…" : "正在读取角色素材…"}
          </Typeset>
        )}
        {error && <FeedbackToast message={error} />}
      </CharacterDetail>
    );
  }
  const importItems = (
    <>
      <DropdownMenuItem onSelect={() => move("subject")}>
        <Contact />
        导入主体
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => move("assets")}>
        <FolderOpen />
        从资产库选择
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => move("upload")}>
        <Upload />
        本地添加
      </DropdownMenuItem>
    </>
  );
  const showIntro = !query.trim() && !listing.page?.total;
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
          <Typeset as="span" className="canvas-character-notice">
            包含 AI 生成内容
          </Typeset>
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
          <section aria-label="我的角色库">
            <Typeset as="h3">我的角色库</Typeset>
            {showIntro && (
              <div className="canvas-character-intro">
                <div className="canvas-character-portraits" aria-hidden>
                  {characterTemplates.slice(0, 4).map((role) => (
                    <span key={role.id}>
                      <Image
                        unoptimized
                        alt=""
                        src={templateImage(role, "portrait")}
                        fill
                        sizes="(max-width:740px) 0px,168px"
                        draggable={false}
                      />
                    </span>
                  ))}
                </div>
                <Typeset as="h2">角色造型</Typeset>
                <Typeset>
                  从面容、体态到发型穿搭，自由塑造独一无二的角色形象
                </Typeset>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={loading}
                    onClick={() => move({ kind: "compose" })}
                  >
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
                      {importItems}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            )}
            {listing.loading && <Typeset role="status">正在读取角色…</Typeset>}
            {listing.failure && (
              <Typeset role="alert">暂时无法读取角色库</Typeset>
            )}
            {query && listing.page?.total === 0 && (
              <Typeset role="status">没有找到相关角色</Typeset>
            )}
            {!!listing.page?.total && (
              <div className="canvas-character-grid">
                {!query && (
                  <NewCharacterTile disabled={loading}>
                    <DropdownMenuItem
                      onSelect={() => move({ kind: "compose" })}
                    >
                      <Sparkles />
                      生成新角色
                    </DropdownMenuItem>
                    {importItems}
                  </NewCharacterTile>
                )}
                {listing.page.items.map((subject) => (
                  <CharacterCard
                    key={subject.id}
                    role={subject}
                    onAction={act}
                    disabled={loading}
                  />
                ))}
              </div>
            )}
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
          </section>
          <CharacterTemplates query={query} onAction={act} disabled={loading} />
          {error && <FeedbackToast message={error} />}
        </section>
      </DialogContent>
    </Dialog>
  );
}
