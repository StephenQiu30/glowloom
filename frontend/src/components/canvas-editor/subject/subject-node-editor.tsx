"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CanvasMediaSelectionContext } from "../lib/canvas-media-selection.ts";
import dynamic from "next/dynamic";
import { getMediaPreview } from "@/api/media";
import { AppButton as Button } from "@/components/shared-ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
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
  type CanvasSubjectLocal,
} from "./subject-node-state.ts";
import { reconcileSubjectSourceRelations } from "../lib/canvas-subject-connections.ts";
import {
  finishSubjectNodeVoiceRecovery,
  SubjectNodeVoice,
  type SubjectNodeVoiceRecovery,
} from "./subject-node-voice.tsx";
import { SubjectNodeMedia } from "./subject-node-media.tsx";
import { subjectSaveMatches, type SubjectSaveFields } from "./subject-save";
const ProjectAssetDialog = dynamic(
  () =>
    import("@/components/media/project-asset-dialog").then(
      (module) => module.ProjectAssetDialog,
    ),
  { loading: () => <p role="status">正在读取资产…</p> },
);
export type SubjectMediaTarget = "primary" | "reference" | "voice";
const MEDIA_KINDS = {
  primary: ["image", "video"],
  reference: ["image"],
  voice: ["audio"],
} satisfies Record<SubjectMediaTarget, string[]>;
type Selection = {
  target: SubjectMediaTarget;
  upload?: boolean;
  canvas?: boolean;
};
export function SubjectNodeEditor({
  client,
  context,
  node,
  subject,
  projectID,
  actorID,
  scopeID,
  voiceRecovery,
  initialSelection,
  onClose,
}: {
  client: CanvasYjsLiveSession;
  context: RequestContext;
  node: CanvasNodeData;
  subject?: UnifiedSubject;
  projectID: string;
  actorID: string;
  scopeID: string;
  voiceRecovery: SubjectNodeVoiceRecovery;
  initialSelection?: Selection;
  onClose: () => void;
}) {
  const selectCanvasMedia = useContext(CanvasMediaSelectionContext);
  const canvasFlight = useRef<AbortController | null>(null);
  const pickerTrigger = useRef<
    Partial<Record<SubjectMediaTarget, HTMLButtonElement | null>>
  >({});
  const pickerReturn = useRef<SubjectMediaTarget | null>(null);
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
    epoch: client.getDocumentEpoch(),
  }));
  const [local, setLocal] = useState(() =>
    materializeSubject(baseline.config, subject),
  );
  const [title, setTitle] = useState(node.title);
  const [selection, setSelection] = useState<Selection | null>(
    initialSelection ?? null,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submission, setSubmission] = useState<{
    fields: SubjectSaveFields;
    voiceAssetID?: string;
  }>();
  const applied = !!submission;
  const [cleared, setCleared] = useState(false);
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
    setCleared(false);
    setError("");
  }
  function add(assets: API.AssetSummary[], chosen = selection) {
    active();
    if (!chosen) throw new Error("素材选择已取消");
    const media = assets.map((asset) => projectSubjectMedia(asset, projectID));
    if (!media.length) throw new Error("请选择素材");
    let next: CanvasSubjectLocal;
    if (chosen.target === "primary") next = { ...local, primary: media[0] };
    else if (chosen.target === "reference")
      next = { ...local, references: [...local.references, ...media] };
    else
      next = {
        ...local,
        voice: { name: assets[0].file_name || "音色", media: media[0] },
      };
    change(next);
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
        if (!title.trim() || Array.from(title.trim()).length > 128)
          throw new Error("主体名称应为1至128个字符");
        const graph = client.getSnapshot().document;
        const target = graph?.nodes.find((item) => item.id === node.id);
        if (
          !graph ||
          !target ||
          canonical(subjectConfig(target)) !== canonical(baseline.config) ||
          target.title !== baseline.title
        )
          throw new Error("主体已被其他编辑更新，请保留当前内容并重新打开");
        const config = cleared
          ? { version: 1 as const }
          : localSubjectConfig(baseline.config, nextLocal);
        const next = reconcileSubjectSourceRelations(graph, {
          ...graph,
          nodes: graph.nodes.map((item) =>
            item.id === node.id
              ? setSubjectConfig({ ...item, title: title.trim() }, config)
              : item,
          ),
        });
        if (!client.canAccept(next))
          throw new Error("画布当前不可编辑，修改已保留");
        client.change(next, true);
        saved = {
          fields: { title: title.trim(), config },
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
      const assetID = selected.serviceData?.media_ref?.asset_id;
      if (!assetID) throw new Error("所选节点没有已保存素材");
      const preview = await getMediaPreview(
        { pid: projectID, asset_id: assetID },
        { signal },
      );
      if (signal.aborted) return;
      checkEpoch();
      const current = client
        .getSnapshot()
        .document?.nodes.find((item) => item.id === selected.id);
      if (
        !current ||
        current.serviceData?.media_ref?.asset_id !== assetID ||
        preview.asset?.id !== assetID ||
        preview.asset.kind !== selected.type
      )
        throw new Error("所选节点素材已变化，请重新选择");
      const next = add([preview.asset], choice);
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
  return (
    <div
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Dialog
        open={!selection?.canvas}
        onOpenChange={(open) => {
          if (!open && !busy) onClose();
        }}
      >
        <DialogContent
          className="canvas-subject-editor sm:max-w-2xl"
          onOpenAutoFocus={(event) => {
            const target = pickerReturn.current;
            pickerReturn.current = null;
            const button = target && pickerTrigger.current[target];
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
          <DialogTitle>编辑画布主体</DialogTitle>
          <DialogDescription>
            修改只保存在此画布，不会更改主体库。
          </DialogDescription>
          <div className="grid gap-2">
            <Label htmlFor={`${node.id}-name`}>主体名称</Label>
            <Input
              id={`${node.id}-name`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={busy}
              readOnly={applied}
              maxLength={128}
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
            <h3>主媒体</h3>
            {local.primary && (
              <div className="h-44 overflow-hidden rounded-md bg-muted">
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
                    setLocal({ description: "", references: [] });
                    setCleared(true);
                  }}
                >
                  移除主媒体并清除主体
                </Button>
              )}
            </div>
          </section>
          <section aria-label="辅助媒体" className="grid gap-2">
            <h3>辅助媒体 · {local.references.length}</h3>
            <div className="flex flex-wrap gap-2">
              {local.references.map((media) => (
                <div className="w-24" key={media.asset_id}>
                  <div className="h-20">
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
                    aria-label={`移除辅助媒体 ${media.asset_id}`}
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
                disabled={
                  !local.primary ||
                  local.references.length >= 120 ||
                  busy ||
                  applied
                }
                onClick={() => chooseAssets("reference", true)}
              >
                本地添加辅助媒体
              </Button>
              <Button
                variant="outline"
                disabled={
                  !local.primary ||
                  local.references.length >= 120 ||
                  busy ||
                  applied
                }
                onClick={() => chooseAssets("reference")}
              >
                资产库辅助媒体
              </Button>
              <Button
                variant="outline"
                disabled={
                  !local.primary ||
                  local.references.length >= 120 ||
                  busy ||
                  applied
                }
                ref={(button) => {
                  pickerTrigger.current.reference = button;
                }}
                onClick={() => chooseCanvas("reference")}
              >
                画布辅助媒体
              </Button>
            </div>
          </section>
          <section aria-label="音色" className="grid gap-2">
            <h3>音色</h3>
            <SubjectNodeVoice
              actorID={actorID}
              context={context}
              scopeID={scopeID}
              projectID={projectID}
              disabled={!local.primary || busy || applied || !canAdoptVoice()}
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
                disabled={!local.primary || busy || applied}
                onClick={() => chooseAssets("voice", true)}
              >
                {local.voice ? "本地替换音色" : "本地添加音色"}
              </Button>
              <Button
                variant="outline"
                disabled={!local.primary || busy || applied}
                onClick={() => chooseAssets("voice")}
              >
                资产库音色
              </Button>
              <Button
                variant="outline"
                disabled={!local.primary || busy || applied}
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
      {selection && !selection.canvas && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind={MEDIA_KINDS[selection.target][0]}
          allowedKinds={MEDIA_KINDS[selection.target]}
          selectionLimit={
            selection.target === "reference"
              ? Math.max(1, 120 - local.references.length)
              : 1
          }
          initialUpload={selection.upload}
          canvasPresentation
          confirmLabel="添加到主体"
          onClose={() => setSelection(null)}
          onAdd={(assets) => {
            add(assets);
          }}
        />
      )}
    </div>
  );
}
