"use client";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "@/components/feedback/notification";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  AtSign,
  Contact,
  FolderOpen,
  MousePointer2,
  Pencil,
  Settings2,
  Upload,
  X,
} from "lucide-react";
import { getSubjectVersion } from "@/api/subjects";
import { Button } from "@/components/ui/button";
import {
  SubjectNodeEditor,
  type SubjectMediaTarget,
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
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import {
  selectedSubjectMedia,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { useRequestContextOwner } from "@/hooks/use-request-context-owner";
import { canonical } from "@/components/generation/draft-save";
import { requireCanvasSubjectVersion } from "@/components/canvas/lib/canvas-subject-source";
import { reconcileSubjectSourceRelations } from "../lib/canvas-subject-connections.ts";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import {
  materializeSubject,
  localSubjectConfig,
  type CanvasSubjectConfig,
  setSubjectConfig,
  subjectConfig,
} from "./subject-node-state.ts";
import { subjectSaveMatches, type SubjectSaveFields } from "./subject-save";
import "./subject-node.css";
export function CanvasSubjectNode({
  client,
  nodeID,
  actorID,
  scopeID,
  projectID,
}: {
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
  const node = view.document?.nodes.find((item) => item.id === nodeID);
  const [open, setOpen] = useState(false);
  const [editorDraft, setEditorDraft] = useState<{
    owner: typeof owner;
    voiceRecovery: SubjectNodeVoiceRecovery;
    initialSelection?: {
      target: SubjectMediaTarget;
      upload?: boolean;
      canvas?: boolean;
    };
  } | null>(null);
  const voiceSession = useRef<{
    context: typeof context;
    owner: typeof owner;
    epoch: string | null;
    recovery: SubjectNodeVoiceRecovery;
  } | null>(null);
  const editing = editorDraft?.owner === owner ? editorDraft : null;
  const canvasButton = useRef<HTMLButtonElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const descriptionButton = useRef<HTMLButtonElement>(null);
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
  const local = config.local;
  const canEdit =
    view.writable && !view.migration && (!subjectID || !!subject || !!local);
  const description = local?.description ?? subject?.description ?? "";
  function activeCardSignal() {
    const card = cardLifetime.current;
    if (card?.owner === owner && !card.signal.aborted && context.isCurrent())
      return card.signal;
  }
  function openEditor(
    initialSelection?: NonNullable<typeof editorDraft>["initialSelection"],
  ) {
    if (!canEdit || !activeCardSignal()) return;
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
      initialSelection,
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
    setInline({
      field,
      value: field === "title" ? node!.title : description,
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
    if (
      !inline.submitted &&
      value === (inline.field === "title" ? inline.title : description)
    ) {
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
        (!value || Array.from(value).length > 128 || value.includes("\0"))
      )
        throw new Error("主体名称应为1至128个字符");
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
      (inline?.field === "title" || event.metaKey || event.ctrlKey)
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
  const clear = async () => {
    const signal = activeCardSignal();
    if (!signal || saveLock.current) return;
    const onSaved = () => {
      setClearDraft(undefined);
      toast.success("主体引用已移除");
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
      const config = { version: 1 } as const;
      const epoch = client.getDocumentEpoch();
      const next = reconcileSubjectSourceRelations(graph, {
        ...graph,
        nodes: graph.nodes.map((item) =>
          item.id === nodeID ? setSubjectConfig(item, config) : item,
        ),
      });
      await saveSubjectGraph(signal, {
        epoch,
        fields: { config },
        submit: () => {
          client.change(next, true);
          setClearDraft({ owner, epoch, config });
        },
        onSaved,
        failure: "移除尚未确认",
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "移除尚未确认");
    }
  };
  return (
    <div
      className="canvas-subject-node"
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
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
      <div className="canvas-subject-heading">
        {inline?.field === "title" ? (
          <Input
            aria-label="主体名称"
            autoFocus
            value={inline.value}
            readOnly={saving || !!inline.submitted}
            maxLength={128}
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
            ref={nameButton}
            variant="ghost"
            size="sm"
            className="min-w-0 flex-1 justify-start"
            aria-label="编辑主体名称"
            disabled={!canEdit || !!inline?.submitted}
            onClick={() => beginInline("title")}
          >
            <AtSign data-icon="inline-start" />
            <span className="truncate">{node.title}</span>
            <Pencil data-icon="inline-end" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="编辑主体"
          disabled={!canEdit}
          onClick={() => openEditor()}
        >
          <Settings2 data-icon="inline-start" />
        </Button>
      </div>
      {inline?.field === "description" ? (
        <Textarea
          aria-label="主体描述"
          placeholder="添加描述…"
          autoFocus
          value={inline.value}
          readOnly={saving || !!inline.submitted}
          maxLength={8192}
          className="min-h-16 resize-none"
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
          className="w-full justify-start"
          aria-label="编辑主体描述"
          disabled={!canEdit || !!inline?.submitted}
          onClick={() => beginInline("description")}
        >
          <span className="truncate">{description || "添加描述…"}</span>
        </Button>
      )}
      <div className="canvas-subject-main">
        {local?.primary ? (
          <SubjectNodeMedia
            scopeID={scopeID}
            media={local.primary}
            config={config}
            projectID={projectID}
            label={node.title}
            interactive
          />
        ) : subject && !local ? (
          <UnifiedSubjectMedia
            scopeID={scopeID}
            media={selectedSubjectMedia(subject, subject.primary)}
            label={subject.name}
            interactive
          />
        ) : (
          <Empty className="canvas-subject-empty">
            <EmptyHeader className="sr-only">
              <EmptyTitle>添加主体主媒体</EmptyTitle>
              <EmptyDescription>
                {subjectID && !local
                  ? (display?.error ?? "正在读取主体…")
                  : "导入主体或添加图片、视频"}
              </EmptyDescription>
            </EmptyHeader>
            {!subjectID || local ? (
              <EmptyContent className="w-full max-w-none gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canEdit}
                  onClick={() => setOpen(true)}
                >
                  <Contact data-icon="inline-start" />
                  导入主体
                </Button>
                <Button
                  ref={canvasButton}
                  variant="ghost"
                  size="sm"
                  disabled={!canEdit}
                  onClick={() =>
                    openEditor({ target: "primary", canvas: true })
                  }
                >
                  <MousePointer2 data-icon="inline-start" />
                  从画布选择
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canEdit}
                  onClick={() => openEditor({ target: "primary" })}
                >
                  <FolderOpen data-icon="inline-start" />
                  从资产库选择
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canEdit}
                  onClick={() =>
                    openEditor({ target: "primary", upload: true })
                  }
                >
                  <Upload data-icon="inline-start" />
                  本地添加
                </Button>
              </EmptyContent>
            ) : (
              <p role={display?.error ? "alert" : "status"}>
                {display?.error ?? "正在读取主体…"}
              </p>
            )}
          </Empty>
        )}
        {(subjectID || local?.primary) && view.writable && (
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
      {local && (
        <>
          <div className="canvas-subject-references" aria-label="辅助媒体">
            {local.references.map((media) => (
              <div key={media.asset_id}>
                <SubjectNodeMedia
                  scopeID={scopeID}
                  media={media}
                  config={config}
                  projectID={projectID}
                  label="辅助媒体"
                />
              </div>
            ))}
          </div>
          {local.voice && (
            <SubjectNodeMedia
              scopeID={scopeID}
              media={local.voice.media}
              config={config}
              projectID={projectID}
              label={local.voice.name}
              interactive
            />
          )}
        </>
      )}
      {subject && !local && (
        <>
          <div className="canvas-subject-references" aria-label="辅助媒体">
            {subject.references.map((media) => (
              <div key={media.binding_id}>
                <UnifiedSubjectMedia
                  scopeID={scopeID}
                  media={selectedSubjectMedia(subject, media)}
                  label={media.file_name}
                />
              </div>
            ))}
          </div>
          {subject.voice && (
            <UnifiedSubjectMedia
              scopeID={scopeID}
              media={selectedSubjectMedia(subject, subject.voice.media)}
              label={subject.voice.name}
              interactive
            />
          )}
        </>
      )}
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
          actorID={actorID}
          scopeID={scopeID}
          client={client}
          context={context}
          node={node}
          subject={subject}
          projectID={projectID}
          voiceRecovery={editing.voiceRecovery}
          initialSelection={editing.initialSelection}
          onClose={() => {
            const signal = activeCardSignal();
            if (!signal) return;
            setEditorDraft(null);
            if (editing.initialSelection?.canvas) {
              const epoch = client.getDocumentEpoch();
              queueMicrotask(() => {
                if (
                  !signal.aborted &&
                  context.isCurrent() &&
                  client.getDocumentEpoch() === epoch
                )
                  canvasButton.current?.focus();
              });
            }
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
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
