"use client";
import { Typeset } from "@/components/ui/typeset";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  CanvasMediaSelectionContext,
  resolvePickedMedia,
} from "../lib/canvas-media-selection.ts";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import { canonical } from "@/components/generation/draft-save";
import type { RequestContext } from "@/lib/request";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { CanvasNodeData } from "../types/canvas.ts";
import {
  localSubjectConfig,
  materializeSubject,
  MAX_SUBJECT_VOICE_NAME_LENGTH,
  projectSubjectMedia,
  requireSubjectLocal,
  setSubjectConfig,
  subjectConfig,
  subjectNameLimit,
  type CanvasSubjectLocal,
  type SubjectLayout,
  SUBJECT_REFERENCE_LIMIT,
} from "./subject-node-state.ts";
import { reconcileSubjectSourceRelations } from "../lib/canvas-subject-connections.ts";
import {
  finishSubjectNodeVoiceRecovery,
  SubjectNodeVoice,
  type SubjectNodeVoiceRecovery,
} from "./subject-node-voice.tsx";
import { SubjectNodeMedia } from "./subject-node-media.tsx";
import { subjectSaveMatches, type SubjectSaveFields } from "./subject-save";
import { LoadingState } from "@/components/layout/loading-state";
const CharacterGenerationDialog = dynamic(
  () =>
    import("./character-generation-dialog").then(
      (module) => module.CharacterGenerationDialog,
    ),
  {
    loading: () => (
      <LoadingState className="p-4">正在打开角色造型…</LoadingState>
    ),
  },
);
const ProjectAssetDialog = dynamic(
  () =>
    import("@/components/media/project-asset-dialog").then(
      (module) => module.ProjectAssetDialog,
    ),
  { loading: () => <LoadingState className="p-4">正在读取资产…</LoadingState> },
);
export type SubjectMediaTarget = "primary" | "reference" | "voice";
const MEDIA_KINDS = {
  primary: ["image", "video"],
  reference: ["image"],
  voice: ["audio"],
} satisfies Record<SubjectMediaTarget, string[]>;
export type SubjectMediaSelection = {
  target: SubjectMediaTarget;
  upload?: boolean;
  canvas?: boolean;
  generate?: boolean;
};
export function SubjectNodeEditor({
  client,
  context,
  node,
  displayName = node.title,
  layout,
  subject,
  projectID,
  actorID,
  scopeID,
  voiceRecovery,
  initialSelection,
  focusVoice = false,
  allowVoice = true,
  onClose,
}: {
  client: CanvasYjsLiveSession;
  context: RequestContext;
  node: CanvasNodeData;
  displayName?: string;
  layout?: SubjectLayout;
  subject?: UnifiedSubject;
  projectID: string;
  actorID: string;
  scopeID: string;
  voiceRecovery: SubjectNodeVoiceRecovery;
  initialSelection?: SubjectMediaSelection;
  focusVoice?: boolean;
  allowVoice?: boolean;
  onClose: () => void;
}) {
  const selectCanvasMedia = useContext(CanvasMediaSelectionContext);
  const canvasFlight = useRef<AbortController | null>(null);
  const pickerTrigger = useRef<
    Partial<Record<SubjectMediaTarget, HTMLButtonElement | null>>
  >({});
  const pickerReturn = useRef<SubjectMediaTarget | null>(null);
  const dubbingButton = useRef<HTMLButtonElement>(null);
  const focusDubbing = useRef(focusVoice);
  const lifetime = useRef<ReturnType<RequestContext["withSignal"]> | null>(
    null,
  );
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = context.withSignal(controller.signal);
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, [context]);
  const [baseline] = useState(() => ({
    config: subjectConfig(node),
    title: node.title,
    displayName,
    layout,
    epoch: client.getDocumentEpoch(),
  }));
  const [local, setLocal] = useState(() =>
    materializeSubject(baseline.config, subject),
  );
  const [title, setTitle] = useState(baseline.displayName);
  const nameLimit = subjectNameLimit(baseline.displayName);
  const [selection, setSelection] = useState<SubjectMediaSelection | null>(
    initialSelection ?? null,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submission, setSubmission] = useState<{
    fields: SubjectSaveFields;
    voiceAssetID?: string;
  }>();
  const applied = !!submission;
  const selectedReferences = useRef(baseline.layout?.references?.slice() ?? []);
  const selectedPrimary = useRef<API.AssetSummary | null>(null);
  const canAddReference =
    local.primary?.kind === "image" &&
    local.references.length < SUBJECT_REFERENCE_LIMIT;
  const [adoptedVoiceAssetID, setAdoptedVoiceAssetID] = useState<string>();
  const lock = useRef(false);
  const currentConfig = { ...baseline.config, local };
  const epochChanged = "画布、账号或空间已变化，请重新打开主体编辑";
  function sameEpoch() {
    return (
      baseline.epoch !== null && client.getDocumentEpoch() === baseline.epoch
    );
  }
  function canAdoptVoice() {
    return sameEpoch() && context.isCurrent() && client.getSnapshot().writable;
  }
  function checkEpoch() {
    if (!sameEpoch()) throw new Error(epochChanged);
  }
  function active() {
    if (!lifetime.current?.isCurrent()) throw new Error(epochChanged);
    checkEpoch();
  }
  function change(next: CanvasSubjectLocal) {
    requireSubjectLocal(next, !!baseline.config.subject_id, "draft");
    setLocal(next);
    setError("");
  }
  function add(assets: API.AssetSummary[], chosen = selection) {
    active();
    if (!chosen) throw new Error("素材选择已取消");
    const media = assets.map((asset) => projectSubjectMedia(asset, projectID));
    if (
      media.length !== 1 ||
      !MEDIA_KINDS[chosen.target].includes(media[0].kind)
    )
      throw new Error("请选择一项符合要求的素材");
    const [item] = media;
    if (chosen.target !== "primary" && local.primary?.kind !== "image")
      throw new Error("请先添加图片主媒体");
    if (chosen.target === "reference" && !canAddReference)
      throw new Error(`图片主体最多添加${SUBJECT_REFERENCE_LIMIT}个辅助来源`);
    if (item.kind === "video" && (local.references.length || local.voice))
      throw new Error("请先移除辅助图片和音色，再替换为视频");
    let next: CanvasSubjectLocal;
    if (chosen.target === "primary") next = { ...local, primary: item };
    else if (chosen.target === "reference")
      next = { ...local, references: [...local.references, item] };
    else
      next = {
        ...local,
        voice: { name: assets[0].file_name || "音色", media: item },
      };
    change(next);
    if (chosen.target === "primary") selectedPrimary.current = assets[0];
    if (chosen.target === "reference") {
      const { width, height } = assets[0];
      selectedReferences.current.push({
        asset_id: item.asset_id,
        width,
        height,
      });
    }
    if (!chosen.canvas) setSelection(null);
    return next;
  }
  async function save(nextLocal = local) {
    const request = lifetime.current;
    if (lock.current || !request?.isCurrent()) return;
    if (!sameEpoch()) {
      setError(epochChanged);
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      let saved = submission;
      if (!saved) {
        if (
          !title.trim() ||
          title.includes("\0") ||
          Array.from(title.trim()).length > nameLimit
        )
          throw new Error(`主体名称应为1至${nameLimit}个字符`);
        const savedTitle =
          title.trim() === baseline.displayName ? baseline.title : title.trim();
        const graph = client.getSnapshot().document;
        const target = graph?.nodes.find((item) => item.id === node.id);
        if (
          !graph ||
          !target ||
          canonical(subjectConfig(target)) !== canonical(baseline.config) ||
          target.title !== baseline.title
        )
          throw new Error("主体已被其他编辑更新，请保留当前内容并重新打开");
        const config =
          (baseline.config.local?.primary || baseline.config.subject_id) &&
          !nextLocal.primary &&
          !nextLocal.description
            ? { version: 1 as const }
            : localSubjectConfig(baseline.config, nextLocal);
        const next = reconcileSubjectSourceRelations(graph, {
          ...graph,
          nodes: graph.nodes.map((item) =>
            item.id === node.id
              ? setSubjectConfig({ ...item, title: savedTitle }, config, {
                  primary: selectedPrimary.current ?? baseline.layout?.primary,
                  previous: baseline.layout,
                  occupied: graph.nodes,
                  references: selectedReferences.current,
                  descriptionHeight:
                    nextLocal.description === baseline.layout?.description &&
                    !selectedPrimary.current
                      ? baseline.layout?.descriptionHeight
                      : undefined,
                })
              : item,
          ),
        });
        if (!client.canAccept(next))
          throw new Error("画布当前不可编辑，修改已保留");
        client.change(next, true);
        saved = {
          fields: { title: savedTitle, config },
          voiceAssetID: adoptedVoiceAssetID ?? nextLocal.voice?.media.asset_id,
        };
        setSubmission(saved);
      }
      await client.waitForSavedSnapshot(
        checkEpoch,
        request.signal,
        subjectSaveMatches(client, node.id, saved.fields),
      );
      if (!request.isCurrent()) return;
      checkEpoch();
      finishSubjectNodeVoiceRecovery(voiceRecovery, saved.voiceAssetID);
      onClose();
    } catch (cause) {
      if (request.isCurrent()) {
        const message = cause instanceof Error ? cause.message : "保存尚未确认";
        setError(sameEpoch() ? message : epochChanged);
      }
    } finally {
      lock.current = false;
      if (request.isCurrent()) setBusy(false);
    }
  }
  function chooseAssets(target: SubjectMediaTarget, upload = false) {
    if (lifetime.current?.isCurrent()) setSelection({ target, upload });
  }
  async function chooseCanvas(
    target: SubjectMediaTarget,
    saveImmediately = false,
  ) {
    const request = lifetime.current;
    if (!request?.isCurrent()) return;
    if (!selectCanvasMedia || !sameEpoch()) {
      setSelection(null);
      setError(selectCanvasMedia ? epochChanged : "画布选择暂不可用");
      return;
    }
    canvasFlight.current?.abort();
    const controller = new AbortController();
    canvasFlight.current = controller;
    const signal = AbortSignal.any([request.signal, controller.signal]);
    const choice = { target, canvas: true };
    pickerReturn.current = saveImmediately ? null : target;
    setSelection(choice);
    setError("");
    try {
      const selected = await selectCanvasMedia(
        node.id,
        MEDIA_KINDS[target],
        signal,
      );
      if (signal.aborted) return;
      checkEpoch();
      if (!selected) {
        if (saveImmediately) onClose();
        return;
      }
      const asset = await resolvePickedMedia(
        client,
        projectID,
        selected,
        signal,
      );
      checkEpoch();
      const next = add([asset], choice);
      if (saveImmediately) await save(next);
    } catch (cause) {
      if (!signal.aborted) {
        const message = cause instanceof Error ? cause.message : "素材无法读取";
        setError(sameEpoch() ? message : epochChanged);
      }
    } finally {
      if (canvasFlight.current === controller) {
        canvasFlight.current = null;
        if (request.isCurrent()) setSelection(null);
      }
    }
  }
  useEffect(() => {
    if (!initialSelection?.canvas) return;
    let active = true;
    // Start the external canvas gesture after the editor mount is committed.
    queueMicrotask(() => {
      if (active) void chooseCanvas(initialSelection.target, true);
    });
    return () => {
      active = false;
    };
    // Initial selection belongs to this mounted editor, like its frozen baseline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const liveEpoch = client.getDocumentEpoch();
  useEffect(() => {
    if (liveEpoch !== baseline.epoch) canvasFlight.current?.abort();
  }, [liveEpoch, baseline.epoch]);
  const direct = !!initialSelection && selection === initialSelection;
  return (
    <div
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Dialog
        open={
          !selection?.canvas && !direct && !(initialSelection && busy && !error)
        }
        onOpenChange={(open) => {
          if (!open && !busy) onClose();
        }}
      >
        <DialogContent
          className="canvas-subject-editor sm:max-w-2xl"
          data-canvas-no-zoom
          data-canvas-shortcuts-ignore
          onOpenAutoFocus={(event) => {
            const target = pickerReturn.current;
            pickerReturn.current = null;
            // Opening from the voice menu focuses the control. Only a separate
            // user action may start the existing synthesis job.
            const button = focusDubbing.current
              ? dubbingButton.current
              : target && pickerTrigger.current[target];
            focusDubbing.current = false;
            if (
              button &&
              !button.disabled &&
              lifetime.current?.isCurrent() &&
              sameEpoch()
            ) {
              event.preventDefault();
              button.focus();
            }
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onEscapeKeyDown={(event) => {
            if (busy || selection) event.preventDefault();
          }}
        >
          <header>
            <DialogTitle>编辑画布主体</DialogTitle>
            <DialogDescription>仅保存到当前画布</DialogDescription>
          </header>
          <div className="canvas-subject-editor-fields">
            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor={`${node.id}-name`}>主体名称</Label>
                <Typeset as="span" variant="caption">
                  {Array.from(title).length} / {nameLimit}
                </Typeset>
              </div>
              <Input
                id={`${node.id}-name`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={busy}
                readOnly={applied}
                aria-invalid={Array.from(title).length > nameLimit}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${node.id}-description`}>主体说明</Label>
              <Textarea
                id={`${node.id}-description`}
                value={local.description}
                onChange={(event) =>
                  setLocal({ ...local, description: event.target.value })
                }
                disabled={busy}
                readOnly={applied}
                maxLength={8192}
              />
            </div>
            <section aria-label="主媒体" className="grid gap-2">
              <Typeset as="h3">主媒体</Typeset>
              {local.primary && (
                <div className="relative h-44 overflow-hidden rounded-md bg-muted">
                  <SubjectNodeMedia
                    scopeID={scopeID}
                    media={local.primary}
                    config={currentConfig}
                    projectID={projectID}
                    label={title}
                    interactive
                  />
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy || applied}
                  onClick={() => chooseAssets("primary", true)}
                >
                  本地添加
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || applied}
                  onClick={() => chooseAssets("primary")}
                >
                  从资产库选择
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || applied}
                  ref={(button) => {
                    pickerTrigger.current.primary = button;
                  }}
                  onClick={() => chooseCanvas("primary")}
                >
                  从画布添加
                </Button>
                {local.primary && (
                  <Button
                    variant="ghost"
                    disabled={busy || applied}
                    onClick={() => {
                      selectedPrimary.current = null;
                      setLocal({
                        description: local.description,
                        references: [],
                      });
                    }}
                  >
                    移除主媒体并清除主体
                  </Button>
                )}
              </div>
            </section>
            {(local.primary?.kind !== "video" ||
              local.references.length > 0) && (
              <section aria-label="辅助媒体" className="grid gap-2">
                <Typeset as="h3">辅助媒体 · {local.references.length}</Typeset>
                <div className="flex flex-wrap gap-2">
                  {local.references.map((media, index) => (
                    <div className="w-24" key={media.asset_id}>
                      <div className="relative h-20 overflow-hidden rounded-md bg-muted">
                        <SubjectNodeMedia
                          scopeID={scopeID}
                          media={media}
                          config={currentConfig}
                          projectID={projectID}
                          label="辅助媒体"
                        />
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`移除第 ${index + 1} 张辅助图片`}
                        disabled={busy || applied}
                        onClick={() =>
                          change({
                            ...local,
                            references: local.references.filter(
                              (item) => item.asset_id !== media.asset_id,
                            ),
                          })
                        }
                      >
                        移除
                      </Button>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={!canAddReference || busy || applied}
                    onClick={() => chooseAssets("reference", true)}
                  >
                    本地添加辅助媒体
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!canAddReference || busy || applied}
                    onClick={() => chooseAssets("reference")}
                  >
                    资产库辅助媒体
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!canAddReference || busy || applied}
                    ref={(button) => {
                      pickerTrigger.current.reference = button;
                    }}
                    onClick={() => chooseCanvas("reference")}
                  >
                    画布辅助媒体
                  </Button>
                </div>
              </section>
            )}
            {((allowVoice && local.primary?.kind !== "video") ||
              local.voice) && (
              <section aria-label="音色" className="grid gap-2">
                <Typeset as="h3">音色</Typeset>
                <SubjectNodeVoice
                  triggerRef={dubbingButton}
                  actorID={actorID}
                  context={context}
                  scopeID={scopeID}
                  projectID={projectID}
                  disabled={
                    local.primary?.kind !== "image" ||
                    busy ||
                    applied ||
                    !canAdoptVoice()
                  }
                  canAdopt={canAdoptVoice}
                  subscribeCanvas={client.subscribe}
                  recovery={voiceRecovery}
                  appliedVoiceAssetID={
                    adoptedVoiceAssetID ?? local.voice?.media.asset_id
                  }
                  onReady={(name, media) => {
                    active();
                    change({ ...local, voice: { name, media } });
                    setAdoptedVoiceAssetID(media.asset_id);
                  }}
                />
                {local.voice && (
                  <>
                    <Label htmlFor={`${node.id}-voice`}>音色名称</Label>
                    <Input
                      id={`${node.id}-voice`}
                      value={local.voice.name}
                      maxLength={MAX_SUBJECT_VOICE_NAME_LENGTH}
                      disabled={busy || applied}
                      onChange={(event) =>
                        setLocal({
                          ...local,
                          voice: { ...local.voice!, name: event.target.value },
                        })
                      }
                    />
                    <SubjectNodeMedia
                      scopeID={scopeID}
                      media={local.voice.media}
                      config={currentConfig}
                      projectID={projectID}
                      label={local.voice.name}
                      interactive
                    />
                  </>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={
                      local.primary?.kind !== "image" || busy || applied
                    }
                    onClick={() => chooseAssets("voice", true)}
                  >
                    {local.voice ? "本地替换音色" : "本地添加音色"}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      local.primary?.kind !== "image" || busy || applied
                    }
                    onClick={() => chooseAssets("voice")}
                  >
                    资产库音色
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      local.primary?.kind !== "image" || busy || applied
                    }
                    ref={(button) => {
                      pickerTrigger.current.voice = button;
                    }}
                    onClick={() => chooseCanvas("voice")}
                  >
                    画布音色
                  </Button>
                  {local.voice && (
                    <Button
                      variant="ghost"
                      disabled={busy || applied}
                      onClick={() => {
                        const next = { ...local };
                        delete next.voice;
                        change(next);
                      }}
                    >
                      删除音色
                    </Button>
                  )}
                </div>
              </section>
            )}
          </div>
          {error && <FeedbackToast message={error} />}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              {busy ? "正在保存…" : applied ? "检查保存状态" : "保存到画布"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {selection?.generate && (
        <CharacterGenerationDialog
          client={client}
          targetID={node.id}
          projectID={projectID}
          scopeID={scopeID}
          source={
            local.primary
              ? !baseline.config.local && subject
                ? { subject }
                : {
                    primary: local.primary,
                    references: local.references,
                    layout: baseline.layout,
                    pin: [local.primary, ...local.references].some(
                      (media) => media.binding_id,
                    )
                      ? baseline.config
                      : undefined,
                  }
              : undefined
          }
          onClose={onClose}
          onAdopt={async (asset) => {
            const next = add([asset]);
            await save(next);
          }}
        />
      )}
      {selection && !selection.generate && !selection.canvas && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind={MEDIA_KINDS[selection.target][0]}
          allowedKinds={MEDIA_KINDS[selection.target]}
          selectionLimit={1}
          initialUpload={selection.upload}
          canvasPresentation
          confirmLabel="确认"
          onClose={() => (direct ? onClose() : setSelection(null))}
          onAdd={async (assets) => {
            const next = add(assets);
            if (direct) await save(next);
          }}
        />
      )}
    </div>
  );
}
