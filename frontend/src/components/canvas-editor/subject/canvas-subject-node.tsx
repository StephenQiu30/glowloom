"use client";
import { Typeset } from "@/components/ui/typeset";
import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  AtSign,
  MapPin,
  Box,
  Sparkles,
  SquareUserRound,
  Contact,
  Pencil,
  Settings2,
  X,
} from "lucide-react";
import {
  assetLabels,
  type AssetKind,
} from "@/components/projects/project-definitions";
import { getSubjectVersion } from "@/api/subjects";
import { Button } from "@/components/ui/button";
import { SubjectMediaMenu, SubjectVoicePreview } from "./subject-media-menu";
import {
  canvasNodeDirectory,
  canvasNodeSlots,
} from "@/components/canvas/lib/canvas-node-index";
import { semanticNodeTitles } from "../lib/canvas-node-defaults";
import {
  SubjectNodeEditor,
  type SubjectMediaSelection,
} from "./subject-node-editor.tsx";
import { CanvasSubjectImport } from "./canvas-subject-import";
import { SubjectNodeMedia } from "./subject-node-media.tsx";
import {
  createSubjectNodeVoiceRecovery,
  type SubjectNodeVoiceRecovery,
} from "./subject-node-voice.tsx";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import type { UnifiedSubject } from "@/components/subjects/unified-contracts";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { canonical } from "@/components/generation/draft-save";
import { requireCanvasSubjectVersion } from "@/components/canvas/lib/canvas-subject-source";
import { reconcileSubjectSourceRelations } from "../lib/canvas-subject-connections.ts";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  materializeSubject,
  localSubjectConfig,
  type CanvasSubjectConfig,
  type SubjectLayout,
  subjectReferenceRatio,
  SUBJECT_REFERENCE_LIMIT,
  setSubjectConfig,
  subjectConfig,
  subjectNameLimit,
} from "./subject-node-state.ts";
import { subjectSaveMatches, type SubjectSaveFields } from "./subject-save";

export function CanvasSubjectNode({
  client,
  nodeID,
  actorID,
  scopeID,
  projectID,
  libraryKind,
}: {
  libraryKind?: AssetKind | null;
  client: CanvasYjsLiveSession;
  nodeID: string;
  actorID: string;
  scopeID: string;
  projectID: string;
}) {
  const owner = useMemo(
    () => ({ client, actorID, scopeID, projectID, nodeID }),
    [client, actorID, scopeID, projectID, nodeID],
  );
  const { context, current } = useRequestContextOwner(owner, scopeID);
  const available = current && context.scopeID === scopeID;
  const view = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const nodes = view.document?.nodes;
  const slot = nodes && canvasNodeSlots(nodes).get(nodeID);
  const node = nodes && slot !== undefined ? nodes[slot] : undefined;
  const [open, setOpen] = useState(false);
  const [editorDraft, setEditorDraft] = useState<{
    owner: typeof owner;
    voiceRecovery: SubjectNodeVoiceRecovery;
    initialSelection?: SubjectMediaSelection;
    focusVoice: boolean;
    layout: SubjectLayout;
  } | null>(null);
  const voiceSession = useRef<{
    context: typeof context;
    owner: typeof owner;
    epoch: string | null;
    recovery: SubjectNodeVoiceRecovery;
  } | null>(null);
  const editing = editorDraft?.owner === owner ? editorDraft : null;
  const canvasButton = useRef<HTMLButtonElement>(null);
  const voiceButton = useRef<HTMLButtonElement>(null);
  const generateButton = useRef<HTMLButtonElement>(null);
  const cardFocus = useRef<{
    trigger: typeof voiceButton;
    epoch: string | null;
    signal: AbortSignal;
  } | null>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const descriptionButton = useRef<HTMLButtonElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const [imageSizes, setImageSizes] = useState<
    Record<string, { width: number; height: number }>
  >({});
  const primaryAsset = useRef<API.AssetSummary | undefined>(undefined);
  const inlineFocus = useRef<{
    field: "title" | "description";
    epoch: string | null;
    signal: AbortSignal;
  } | null>(null);
  const cardLifetime = useRef<{
    owner: typeof owner;
    signal: AbortSignal;
  } | null>(null);
  const saveLock = useRef<AbortSignal | null>(null);
  const inlineCancelled = useRef(false);
  const [inlineDraft, setInline] = useState<{
    field: "title" | "description";
    value: string;
    initial: string;
    layout: SubjectLayout;
    title: string;
    config: CanvasSubjectConfig;
    submitted?: SubjectSaveFields;
    epoch: string | null;
    owner: typeof owner;
  } | null>(null);
  const inline = inlineDraft?.owner === owner ? inlineDraft : null;
  const [pendingSave, setPendingSave] = useState<{
    owner: typeof owner;
    signal: AbortSignal;
  } | null>(null);
  const saving = pendingSave?.owner === owner;
  const [clearDraft, setClearDraft] = useState<{
    owner: typeof owner;
    epoch: string | null;
    config: CanvasSubjectConfig;
  }>();
  const clearing = clearDraft?.owner === owner ? clearDraft : undefined;
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    cardLifetime.current = { owner, signal: lifetime.signal };
    return () => {
      lifetime.abort();
      cardLifetime.current = null;
      voiceSession.current = null;
      if (saveLock.current === lifetime.signal) saveLock.current = null;
    };
  }, [context, owner]);
  useLayoutEffect(() => {
    if (inline) return;
    const focus = inlineFocus.current;
    inlineFocus.current = null;
    if (
      focus &&
      !focus.signal.aborted &&
      context.isCurrent() &&
      client.getDocumentEpoch() === focus.epoch
    )
      (focus.field === "title"
        ? nameButton
        : descriptionButton
      ).current?.focus();
  }, [client, context, inline, owner]);
  useLayoutEffect(() => {
    const focus = cardFocus.current;
    if (!focus || saving || clearing || open || editing) return;
    cardFocus.current = null;
    if (
      !focus.signal.aborted &&
      context.isCurrent() &&
      client.getDocumentEpoch() === focus.epoch &&
      document.activeElement === document.body
    ) {
      focus.trigger.current?.focus({ preventScroll: true });
    }
  }, [client, context, clearing, saving, open, editing]);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    subject?: UnifiedSubject;
    error?: string;
  } | null>(null);
  const [error, setError] = useState("");
  const config = node ? subjectConfig(node) : null;
  const subjectID = config?.subject_id,
    versionID = config?.version_id;
  const identity = JSON.stringify([
    context.key,
    projectID,
    subjectID,
    versionID,
    retry,
  ]);
  useEffect(() => {
    if (!available || !context.isCurrent() || !subjectID || !versionID) return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    getSubjectVersion({ id: subjectID, version: versionID }, { signal })
      .then((value) =>
        requireCanvasSubjectVersion(value, scopeID, {
          subject_id: subjectID,
          version_id: versionID,
        }),
      )
      .then((subject) => {
        if (isCurrent()) setResult({ key: identity, subject });
      })
      .catch(() => {
        if (isCurrent())
          setResult({ key: identity, error: "主体已删除或当前空间无权读取" });
      });
    return () => controller.abort();
  }, [available, context, subjectID, versionID, scopeID, identity]);
  if (!available || !node || !config) return null;
  const display = result?.key === identity ? result : null;
  const subject = display?.subject;
  const local =
    config.local ?? (subject ? materializeSubject(config, subject) : undefined);
  const name =
    node.title === semanticNodeTitles.主体 && nodes && slot !== undefined
      ? canvasNodeDirectory(nodes).mentions[slot].title
      : node.title;
  const nameLimit = subjectNameLimit(
    inline?.field === "title" ? inline.initial : name,
  );
  const canEdit =
    view.writable && !view.migration && (!subjectID || !!subject || !!local);
  const description = local?.description ?? subject?.description ?? "";
  const imageSubject = local?.primary?.kind === "image";
  const characterTools =
    libraryKind === undefined || libraryKind === "character";
  const Placeholder =
    libraryKind === "location"
      ? MapPin
      : libraryKind === "prop"
        ? Box
        : libraryKind === null
          ? Box
          : SquareUserRound;
  const referenceSizes = local?.references.map(({ asset_id, binding_id }) => {
    const bound = binding_id
      ? subject?.references.find((media) => media.binding_id === binding_id)
      : undefined;
    return bound ?? { asset_id, ...imageSizes[asset_id] };
  });
  function currentLayout(): SubjectLayout {
    return {
      references: referenceSizes,
      primary: local?.primary?.binding_id
        ? subject?.primary
        : primaryAsset.current,
      description,
      descriptionHeight: descriptionButton.current?.offsetHeight,
    };
  }
  function activeCardSignal() {
    const card = cardLifetime.current;
    if (card?.owner === owner && !card.signal.aborted && context.isCurrent())
      return card.signal;
  }
  function openEditor(initialSelection?: SubjectMediaSelection | "dubbing") {
    if (
      !canEdit ||
      !activeCardSignal() ||
      saveLock.current ||
      inline?.submitted
    )
      return;
    const epoch = client.getDocumentEpoch();
    let session = voiceSession.current;
    if (
      session?.owner !== owner ||
      session.context !== context ||
      session.epoch !== epoch
    ) {
      session = {
        owner,
        context,
        epoch,
        recovery: createSubjectNodeVoiceRecovery(),
      };
      voiceSession.current = session;
    }
    setEditorDraft({
      owner,
      initialSelection:
        initialSelection === "dubbing" ? undefined : initialSelection,
      focusVoice: initialSelection === "dubbing",
      layout: currentLayout(),
      voiceRecovery: session.recovery,
    });
  }
  function beginInline(field: "title" | "description") {
    if (
      !canEdit ||
      inline?.submitted ||
      !activeCardSignal() ||
      saveLock.current
    )
      return;
    inlineCancelled.current = false;
    const initial = field === "title" ? name : description;
    setInline({
      field,
      initial,
      value: initial,
      layout: currentLayout(),
      title: node!.title,
      config: structuredClone(config!),
      epoch: client.getDocumentEpoch(),
      owner,
    });
  }
  function requestInlineFocus(field: "title" | "description") {
    const signal = activeCardSignal();
    if (signal)
      inlineFocus.current = { field, epoch: client.getDocumentEpoch(), signal };
  }
  async function saveSubjectGraph(
    cardSignal: AbortSignal,
    {
      epoch,
      fields,
      submit,
      onSaved,
      failure,
    }: {
      epoch: string | null;
      fields: SubjectSaveFields;
      submit?: () => void;
      onSaved: () => void;
      failure: string;
    },
  ) {
    const { signal, isCurrent } = context.withSignal(cardSignal);
    const message = "画布、账号或空间已变化，请重新编辑";
    const sameEpoch = () => !!epoch && client.getDocumentEpoch() === epoch;
    if (!isCurrent() || saveLock.current) return;
    if (!sameEpoch()) {
      setError(message);
      return;
    }
    const checkEpoch = () => {
      if (!sameEpoch()) throw new Error(message);
    };
    saveLock.current = cardSignal;
    setPendingSave({ owner, signal: cardSignal });
    setError("");
    try {
      submit?.();
      await client.waitForSavedSnapshot(
        checkEpoch,
        signal,
        subjectSaveMatches(client, nodeID, fields),
      );
      if (isCurrent() && sameEpoch()) onSaved();
    } catch (cause) {
      if (isCurrent() && sameEpoch())
        setError(cause instanceof Error ? cause.message : failure);
    } finally {
      if (saveLock.current === cardSignal) saveLock.current = null;
      setPendingSave((pending) =>
        pending?.signal === cardSignal ? null : pending,
      );
    }
  }
  async function commitInline(restoreFocus = false) {
    const signal = activeCardSignal();
    if (!inline || !signal || saveLock.current || inlineCancelled.current)
      return;
    const value = inline.field === "title" ? inline.value.trim() : inline.value;
    if (!inline.submitted && value === inline.initial) {
      if (restoreFocus) requestInlineFocus(inline.field);
      setInline(null);
      return;
    }
    const onSaved = () => {
      if (restoreFocus) requestInlineFocus(inline.field);
      setInline(null);
    };
    try {
      if (inline.submitted) {
        await saveSubjectGraph(signal, {
          epoch: inline.epoch,
          fields: inline.submitted,
          onSaved,
          failure: "保存尚未确认",
        });
        return;
      }
      const graph = client.getSnapshot().document;
      const target = graph?.nodes.find((item) => item.id === nodeID);
      if (
        !graph ||
        !target ||
        target.title !== inline.title ||
        canonical(subjectConfig(target)) !== canonical(inline.config)
      )
        throw new Error("主体已被其他编辑更新，当前输入已保留");
      if (
        inline.field === "title" &&
        (!value || Array.from(value).length > nameLimit || value.includes("\0"))
      )
        throw new Error(`主体名称应为1至${nameLimit}个字符`);
      const nextConfig =
        inline.field === "description"
          ? localSubjectConfig(inline.config, {
              ...materializeSubject(inline.config, subject),
              description: value,
            })
          : inline.config;
      const next = reconcileSubjectSourceRelations(graph, {
        ...graph,
        nodes: graph.nodes.map((item) =>
          item.id === nodeID
            ? setSubjectConfig(
                {
                  ...item,
                  title: inline.field === "title" ? value : item.title,
                },
                nextConfig,
                {
                  previous: inline.layout,
                  primary: inline.layout.primary,
                  description: inline.layout.description,
                  descriptionHeight:
                    inline.field === "description"
                      ? descriptionField.current?.offsetHeight
                      : inline.layout.descriptionHeight,
                },
              )
            : item,
        ),
      });
      if (!client.canAccept(next))
        throw new Error("画布当前不可编辑，当前输入已保留");
      const fields: SubjectSaveFields =
        inline.field === "title" ? { title: value } : { config: nextConfig };
      await saveSubjectGraph(signal, {
        epoch: inline.epoch,
        fields,
        submit: () => {
          client.change(next, true);
          setInline({ ...inline, submitted: fields });
        },
        onSaved,
        failure: "保存尚未确认",
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存尚未确认");
    }
  }
  function inlineKey(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeInline();
    } else if (
      event.key === "Enter" &&
      (inline?.field === "title" || !event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      void commitInline(true);
    }
  }
  function closeInline() {
    if (saveLock.current) return;
    inlineCancelled.current = true;
    if (inline) requestInlineFocus(inline.field);
    setInline(null);
    setError("");
  }
  const clear = async (part?: "voice" | { referenceID: string }) => {
    const signal = activeCardSignal();
    if (!signal || saveLock.current) return;
    const onSaved = () => {
      if (part)
        cardFocus.current = {
          trigger: part === "voice" ? voiceButton : canvasButton,
          epoch: client.getDocumentEpoch(),
          signal,
        };
      setClearDraft(undefined);
    };
    try {
      if (clearing) {
        await saveSubjectGraph(signal, {
          epoch: clearing.epoch,
          fields: { config: clearing.config },
          onSaved,
          failure: "移除尚未确认",
        });
        return;
      }
      const graph = client.getSnapshot().document;
      if (!graph || !client.canAccept(graph))
        throw new Error("画布当前不可编辑");
      const target = graph.nodes.find((item) => item.id === nodeID);
      if (!target || canonical(subjectConfig(target)) !== canonical(config))
        throw new Error("主体已更新，请重新选择要移除的素材");
      let nextConfig: CanvasSubjectConfig = description
        ? { version: 1, local: { description, references: [] } }
        : { version: 1 };
      if (part) {
        const draft = materializeSubject(config, subject);
        if (part === "voice") delete draft.voice;
        else
          draft.references = draft.references.filter(
            (item) => item.asset_id !== part.referenceID,
          );
        nextConfig = localSubjectConfig(config, draft);
      }
      const epoch = client.getDocumentEpoch();
      const previous = currentLayout();
      const next = reconcileSubjectSourceRelations(graph, {
        ...graph,
        nodes: graph.nodes.map((item) =>
          item.id === nodeID
            ? setSubjectConfig(item, nextConfig, { previous, ...previous })
            : item,
        ),
      });
      await saveSubjectGraph(signal, {
        epoch,
        fields: { config: nextConfig },
        submit: () => {
          client.change(next, true);
          setClearDraft({ owner, epoch, config: nextConfig });
        },
        onSaved,
        failure: "移除尚未确认",
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "移除尚未确认");
    }
  };
  const mediaBusy = saving || !!clearing || !!inline?.submitted;
  return (
    <div
      className="canvas-subject-node"
      data-canvas-wheel-scroll
      data-filled={!!local?.primary}
      data-primary={local?.primary?.kind}
      data-readonly={!canEdit}
      onMouseDown={(event) => {
        if (
          (event.target as Element).closest(
            "button,input,textarea,select,a,audio,video",
          )
        )
          event.stopPropagation();
      }}
      onPointerDown={(event) => {
        if (
          (event.target as Element).closest(
            "button,input,textarea,select,a,audio,video",
          )
        )
          event.stopPropagation();
      }}
    >
      {characterTools && canEdit && imageSubject && (
        <div
          className="canvas-subject-style"
          role="toolbar"
          aria-label="主体工具栏"
          data-canvas-shortcuts-ignore
          data-canvas-no-zoom
        >
          <Button
            ref={generateButton}
            variant="ghost"
            disabled={saving}
            onClick={() => openEditor({ target: "primary", generate: true })}
          >
            <Sparkles />
            角色造型
          </Button>
        </div>
      )}
      <div className="canvas-subject-heading">
        {inline?.field === "title" ? (
          <div
            className="canvas-subject-name-edit"
            data-canvas-shortcuts-ignore
          >
            <AtSign />
            <Input
              aria-label="主体名称"
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              value={inline.value}
              readOnly={saving || !!inline.submitted}
              aria-invalid={Array.from(inline.value).length > nameLimit}
              onChange={(event) =>
                setInline({ ...inline, value: event.target.value })
              }
              onKeyDown={inlineKey}
              onBlur={() => {
                if (!inline.submitted) void commitInline();
              }}
            />
            <span>
              {Array.from(inline.value).length} / {nameLimit}
            </span>
          </div>
        ) : (
          <Button
            ref={nameButton}
            variant="ghost"
            size="sm"
            className="canvas-subject-name"
            aria-label="编辑主体名称"
            disabled={!canEdit || !!inline?.submitted}
            onClick={() => beginInline("title")}
          >
            <AtSign />
            <Typeset as="span" className="truncate">
              {name}
            </Typeset>
            {canEdit && <Pencil />}
          </Button>
        )}
        <div className="canvas-subject-actions">
          {canEdit && (
            <Button
              variant="ghost"
              size="icon-sm"
              ref={settingsButton}
              className="canvas-subject-settings"
              aria-label="编辑主体"
              disabled={saving || !!inline?.submitted}
              onClick={() => openEditor()}
            >
              <Settings2 />
            </Button>
          )}
          {local?.voice ? (
            <SubjectVoicePreview
              key={JSON.stringify([identity, local.voice.media])}
              name={local.voice.name}
              triggerRef={voiceButton}
              disabled={mediaBusy}
              onChoose={openEditor}
              onDubbing={() => openEditor("dubbing")}
              onRemove={canEdit ? () => void clear("voice") : undefined}
            >
              <SubjectNodeMedia
                scopeID={scopeID}
                media={local.voice.media}
                config={config}
                projectID={projectID}
                label={local.voice.name}
                voicePreview
                interactive
              />
            </SubjectVoicePreview>
          ) : characterTools && imageSubject && canEdit ? (
            <SubjectMediaMenu
              target="voice"
              triggerRef={voiceButton}
              disabled={mediaBusy}
              onChoose={openEditor}
              onDubbing={() => openEditor("dubbing")}
            />
          ) : null}
        </div>
      </div>
      {inline?.field === "description" ? (
        <Textarea
          data-canvas-shortcuts-ignore
          aria-label="主体描述"
          ref={descriptionField}
          placeholder="添加描述..."
          autoFocus
          rows={1}
          value={inline.value}
          readOnly={saving || !!inline.submitted}
          maxLength={8192}
          className="canvas-subject-description"
          onChange={(event) =>
            setInline({ ...inline, value: event.target.value })
          }
          onKeyDown={inlineKey}
          onBlur={() => {
            if (!inline.submitted) void commitInline();
          }}
        />
      ) : (
        <Button
          ref={descriptionButton}
          variant="ghost"
          size="sm"
          className="canvas-subject-description"
          data-empty={!description}
          aria-label="编辑主体描述"
          disabled={!canEdit || !!inline?.submitted}
          onClick={() => beginInline("description")}
        >
          {description || "添加描述..."}
        </Button>
      )}
      <div className="canvas-subject-body">
        <div className="canvas-subject-main">
          {local?.primary ? (
            <SubjectNodeMedia
              scopeID={scopeID}
              media={local.primary}
              assetRef={primaryAsset}
              mainPreview
              config={config}
              projectID={projectID}
              label={name}
              interactive
            />
          ) : (
            <Empty className="canvas-subject-empty">
              <EmptyHeader className="sr-only">
                <EmptyTitle>添加主体主媒体</EmptyTitle>
                <EmptyDescription>导入主体或添加图片、视频</EmptyDescription>
              </EmptyHeader>
              {!subjectID || local ? (
                <>
                  <Placeholder
                    aria-hidden
                    className="canvas-subject-placeholder"
                  />
                  {canEdit && (
                    <EmptyContent>
                      {characterTools ? (
                        <>
                          <Button
                            ref={generateButton}
                            variant="ghost"
                            disabled={saving}
                            onClick={() =>
                              openEditor({ target: "primary", generate: true })
                            }
                          >
                            <Sparkles />
                            {libraryKind === "character"
                              ? "生成角色造型"
                              : "生成新角色"}
                          </Button>
                          <Button
                            ref={importButton}
                            variant="ghost"
                            disabled={saving}
                            onClick={() => setOpen(true)}
                          >
                            <Contact />
                            导入主体
                          </Button>
                        </>
                      ) : libraryKind ? (
                        <Typeset
                          as="span"
                          variant="caption"
                          className="inline-flex items-center gap-1"
                        >
                          <Placeholder aria-hidden className="size-4" />
                          {assetLabels[libraryKind]}
                        </Typeset>
                      ) : null}
                      <SubjectMediaMenu
                        target="primary"
                        triggerRef={canvasButton}
                        disabled={saving}
                        onChoose={openEditor}
                      />
                    </EmptyContent>
                  )}
                </>
              ) : (
                <Typeset role={display?.error ? "alert" : "status"}>
                  {display?.error ?? "正在读取主体…"}
                </Typeset>
              )}
            </Empty>
          )}
          {(subjectID || local?.primary) &&
            view.writable &&
            !view.migration && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="canvas-subject-clear"
                aria-label="移除主媒体并清除主体"
                disabled={saving || !!clearing}
                onClick={() => void clear()}
              >
                <X />
              </Button>
            )}
        </div>
        {local && (imageSubject || local.references.length > 0) && (
          <div
            className="canvas-subject-references"
            aria-label="辅助媒体"
            style={
              {
                "--reference-ratio": subjectReferenceRatio(referenceSizes),
              } as CSSProperties
            }
          >
            {local.references.map((media, index) => (
              <div
                key={media.asset_id}
                onLoadCapture={(event) => {
                  const image = event.target;
                  if (
                    !(image instanceof HTMLImageElement) ||
                    media.binding_id ||
                    !image.naturalWidth ||
                    !image.naturalHeight
                  )
                    return;
                  const width = image.naturalWidth,
                    height = image.naturalHeight;
                  setImageSizes((sizes) =>
                    sizes[media.asset_id]?.width === width &&
                    sizes[media.asset_id]?.height === height
                      ? sizes
                      : { ...sizes, [media.asset_id]: { width, height } },
                  );
                }}
              >
                <SubjectNodeMedia
                  scopeID={scopeID}
                  media={media}
                  config={config}
                  projectID={projectID}
                  label="辅助媒体"
                  interactive={media.kind === "image"}
                />
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`移除第 ${index + 1} 张辅助图片`}
                    className="canvas-subject-clear"
                    disabled={mediaBusy}
                    onClick={() => void clear({ referenceID: media.asset_id })}
                  >
                    <X />
                  </Button>
                )}
              </div>
            ))}
            {canEdit &&
              imageSubject &&
              local.references.length < SUBJECT_REFERENCE_LIMIT && (
                <SubjectMediaMenu
                  target="reference"
                  triggerRef={canvasButton}
                  disabled={mediaBusy}
                  onChoose={openEditor}
                />
              )}
          </div>
        )}
      </div>
      {display?.error && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setRetry((value) => value + 1)}
        >
          重试读取
        </Button>
      )}
      {inline?.submitted && !saving && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void commitInline(true)}
          >
            检查保存状态
          </Button>
          <Button variant="ghost" size="sm" onClick={closeInline}>
            关闭保存检查
          </Button>
        </div>
      )}
      {clearing && !saving && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void clear()}>
            检查移除状态
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setClearDraft(undefined);
              setError("");
            }}
          >
            关闭移除检查
          </Button>
        </div>
      )}
      {error && <FeedbackToast message={error} />}
      {editing && (
        <SubjectNodeEditor
          allowVoice={characterTools}
          actorID={actorID}
          scopeID={scopeID}
          client={client}
          context={context}
          node={node}
          displayName={name}
          subject={subject}
          projectID={projectID}
          voiceRecovery={editing.voiceRecovery}
          initialSelection={editing.initialSelection}
          layout={editing.layout}
          focusVoice={editing.focusVoice}
          onClose={() => {
            const signal = activeCardSignal();
            if (!signal) return;
            cardFocus.current = {
              signal,
              epoch: client.getDocumentEpoch(),
              trigger:
                editing.focusVoice ||
                editing.initialSelection?.target === "voice"
                  ? voiceButton
                  : editing.initialSelection?.generate
                    ? generateButton
                    : editing.initialSelection
                      ? canvasButton
                      : settingsButton,
            };
            setEditorDraft(null);
          }}
        />
      )}
      {open && (
        <CanvasSubjectImport
          key={JSON.stringify([actorID, scopeID, projectID, nodeID])}
          client={client}
          nodeID={nodeID}
          actorID={actorID}
          scopeID={scopeID}
          onClose={() => {
            const signal = activeCardSignal();
            if (signal)
              cardFocus.current = {
                signal,
                epoch: client.getDocumentEpoch(),
                trigger: importButton,
              };
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
