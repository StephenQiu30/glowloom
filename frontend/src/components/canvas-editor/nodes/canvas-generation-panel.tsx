"use client";
import { dramaData } from "../lib/drama-document";
import {
  StyleLibraryPopover,
  type StyleDetail,
} from "@/components/styles/style-library-popover";
import {
  Paintbrush,
  X,
  Clapperboard,
  Copy,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { isImeComposing } from "@glowloom/canvas";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { toast } from "@/components/feedback/notification";
import styles from "./canvas-generation-panel.module.css";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";
import { readProjectMediaPreview } from "@/components/media/project-preview";
import { RequestError } from "@/lib/request";
import { getOperation } from "@/api/operations";
import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import { requireTask } from "@/components/generation/contracts";
import type { CanvasComposerOwner } from "@/components/generation/generation-input";
import type { ComposerSession } from "@/components/generation/composer-session";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { replaceCanvasNodeAsset } from "../lib/canvas-asset-replacement.ts";
import { withGeneratedText } from "@/components/canvas/lib/canvas-operation-result";
import { canvasSubjectSources } from "@/components/canvas/lib/canvas-subject-source";
import { isShotVideo } from "@/components/canvas/lib/shot-video";
import { CanvasSubjectConnectionBar } from "../subject/canvas-subject-connection-bar.tsx";
import type { CanvasLinkedReferenceSource } from "@/components/generation/reference-source";
import { canvasInputPort } from "../constants/canvas-input-ports.ts";
import { removeCanvasReferences } from "../lib/canvas-reference-state.ts";
import { canvasEdgeReferenceFiles } from "../lib/canvas-resource-references.ts";
import { canonical } from "@/components/generation/draft-save";

const PromptSkillDialog = dynamic(() =>
  import("@/components/generation/prompt-skill-dialog").then(
    (m) => m.PromptSkillDialog,
  ),
);
const CanvasCinemaKitBar = dynamic(
  () =>
    import("../cinema-kit/canvas-cinema-kit.tsx").then(
      (m) => m.CanvasCinemaKitBar,
    ),
  {
    loading: () => (
      <Skeleton
        className="h-[60px] w-full"
        role="status"
        aria-label="正在读取工具箱设置"
      />
    ),
  },
);
const RichGeneration = dynamic(
  () =>
    import("@/components/generation/rich-generation").then(
      (module) => module.RichGeneration,
    ),
  {
    loading: () => (
      <Skeleton
        className="canvas-generator-loading w-full"
        role="status"
        aria-label="正在打开生成器"
      />
    ),
  },
);

export type CanvasPromptSelection = {
  nodeID: string;
  canvasID: string;
  epoch: ReturnType<CanvasYjsLiveSession["getDocumentEpoch"]>;
  from: number;
  to: number;
};

export function CanvasGenerationPanel({
  nodeControls,
  client,
  ownerKey,
  nodeID,
  canvasID,
  projectID,
  onOperationReady,
  onSubmitted,
  onStartReferenceSelection,
  returnSelection: returnSelectionRef,
}: {
  nodeControls?: React.ReactNode;
  client: CanvasYjsLiveSession;
  ownerKey?: string;
  nodeID: string;
  canvasID: string;
  projectID: string;
  onOperationReady?: (nodeID: string, operationID: string) => void;
  onSubmitted?: () => void;
  onStartReferenceSelection?: () => void;
  returnSelection?: React.RefObject<CanvasPromptSelection | null>;
}) {
  const view = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const empty = useMemo(() => emptyPromptDraft(), []);
  const [recoveryError, setRecoveryError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const node = view.document?.nodes.find((item) => item.id === nodeID);
  const asset = Boolean(node?.documentData?.parameters?.values?.assetEvidence);
  const [cinemaOpen, setCinemaOpen] = useState(!asset);
  const [skillTarget, setSkillTarget] = useState<{
    nodeID: string;
    epoch: string;
    kind: "image" | "video";
    draft: PromptDraft;
  } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusCinemaToggle = useRef(false);
  useLayoutEffect(() => {
    if (!focusCinemaToggle.current) return;
    focusCinemaToggle.current = false;
    panel.current
      ?.querySelector<HTMLButtonElement>(
        cinemaOpen ? "[data-cinema-hide]" : "[data-cinema-show]",
      )
      ?.focus({ preventScroll: true });
  }, [cinemaOpen]);
  const expandButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    function onEscape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        isImeComposing(event) ||
        !(event.target instanceof Element) ||
        !panel.current?.contains(event.target) ||
        panel.current.querySelector(
          '[aria-expanded="true"]:not([data-generator-expand], [data-cinema-hide])',
        )
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      expandButton.current?.focus({ preventScroll: true });
    }
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [expanded]);
  const retained = view.inputDrafts[nodeID];
  const editor = useRef<ComposerSession | null>(null);
  const motionButton = useRef<HTMLButtonElement>(null);
  const reportedOperation = useRef<string | null>(null);
  const resultOwner = useRef<{
    controller: AbortController;
    client: CanvasYjsLiveSession;
    nodeID: string;
    projectID: string;
  } | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    resultOwner.current = { controller, client, nodeID, projectID };
    return () => {
      resultOwner.current = null;
      controller.abort();
    };
  }, [client, nodeID, projectID]);
  const operationReady = useCallback(
    (operationID: string) => {
      if (reportedOperation.current === operationID) return;
      reportedOperation.current = operationID;
      onOperationReady?.(nodeID, operationID);
      onSubmitted?.();
    },
    [nodeID, onOperationReady, onSubmitted],
  );
  if (!node || !["text", "image", "video", "audio"].includes(node.type))
    return null;
  const capability = node.type as "text" | "image" | "video" | "audio";
  const input =
    retained?.draft ??
    (node.serviceData?.config?.draft?.composer as PromptDraft | undefined) ??
    empty;
  const references = (view.document?.nodes ?? []).flatMap((item) => {
    const assetID = item.documentData?.fileReferences?.find(
      (ref) => ref.purpose === "CONTENT",
    )?.fileId;
    return item.id !== nodeID &&
      ["image", "video", "audio"].includes(item.type) &&
      assetID
      ? [
          {
            nodeID: item.id,
            title: item.title,
            kind: item.type as "image" | "video" | "audio",
            assetID,
          },
        ]
      : [];
  });
  const drama = dramaData(node);
  const ratio = node.documentData?.parameters?.values?.assetRatio;
  const [actorId, scopeId] = (ownerKey ?? "").split("/");
  const preset = node.documentData?.parameters?.values?.assetStyle;
  const style =
    preset &&
    typeof preset === "object" &&
    "name" in preset &&
    typeof preset.name === "string" &&
    "id" in preset &&
    typeof preset.id === "string"
      ? { name: preset.name, id: preset.id }
      : null;
  const locked = !view.writable || view.migration;
  function changeValue(key: string, value: unknown) {
    const current = client.getSnapshot(),
      graph = current.document;
    const target = graph?.nodes.find((n) => n.id === nodeID),
      data = target?.documentData;
    if (
      !graph ||
      !data?.parameters ||
      !current.writable ||
      current.migration ||
      locked
    )
      return;
    const values = { ...data.parameters.values };
    if (value === null) delete values[key];
    else values[key] = value;
    const next = {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id !== nodeID
          ? n
          : {
              ...n,
              documentData: {
                ...data,
                parameters: { ...data.parameters, values },
              },
            },
      ),
    };
    if (!client.canAccept(next)) {
      toast.error("画布暂时无法保存");
      return;
    }
    client.change(next, true);
  }
  function changeStyle(value: Readonly<StyleDetail> | null) {
    changeValue(
      "assetStyle",
      value && {
        id: value.id,
        name: value.name,
        prompt_fragment: value.prompt_fragment,
        negative_prompt: value.negative_prompt,
      },
    );
  }
  const owner: CanvasComposerOwner = {
    compositionRatio: asset ? (v) => changeValue("assetRatio", v) : undefined,
    styleControl: asset && actorId && scopeId && (
      <div className="flex shrink-0 items-center" data-canvas-shortcuts-ignore>
        <StyleLibraryPopover
          value={style}
          onChange={changeStyle}
          owner={{ actorId, scopeId }}
          disabled={locked}
        >
          <Button
            variant="ghost"
            size="sm"
            data-size="toolbar"
            disabled={locked}
            aria-label="选择节点风格"
          >
            <Paintbrush />
            <span className="max-w-28 truncate">{style?.name ?? "风格"}</span>
          </Button>
        </StyleLibraryPopover>
        {style && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="移除节点风格"
            disabled={locked}
            onClick={() => changeStyle(null)}
          >
            <X />
          </Button>
        )}
      </div>
    ),
    preferredRatio: typeof ratio === "string" ? ratio : undefined,
    taskIdentity: ownerKey,
    contextKey: `${canvasID}/${nodeID}`,
    readOnly: !view.writable || view.migration,
    draft: input,
    onChange: (draft) => client.inputs.change(nodeID, draft),
    onSession: (session, initialDraft) => {
      editor.current = session;
      // Binding also guards IME and keeps the authoritative draft in this editor.
      const dispose = client.inputs.bind(nodeID, session, initialDraft);
      const pending = returnSelectionRef?.current;
      if (returnSelectionRef && pending) {
        returnSelectionRef.current = null;
        if (
          client.getSnapshot().writable &&
          !client.getSnapshot().migration &&
          pending.nodeID === nodeID &&
          pending.canvasID === canvasID &&
          pending.epoch === client.getDocumentEpoch()
        ) {
          session.editor
            .chain()
            .setTextSelection({ from: pending.from, to: pending.to })
            .focus(undefined, { scrollIntoView: false })
            .run();
        }
      }
      return () => {
        dispose();
        if (editor.current === session) editor.current = null;
      };
    },
    waitForNode: async () => {
      await client.waitForSaved(
        () => {
          if (
            !client
              .getSnapshot()
              .document?.nodes.some((item) => item.id === nodeID)
          )
            throw new Error("节点已不存在");
        },
        undefined,
        { waitForGesture: true },
      );
    },
    flush: async (draft) => {
      if (editor.current?.composing) throw new Error("请先完成当前输入法组合");
      if (!client.inputs.change(nodeID, draft, true))
        throw new Error("生成输入尚未保存");
      return client.inputs.prepare(nodeID);
    },
    referenceSources: references,
    onStartReferenceSelection:
      onStartReferenceSelection &&
      (() => {
        const access = client.getSnapshot();
        if (!access.writable || access.migration) return;
        const active = editor.current;
        if (!active || active.composing || active.editor.isDestroyed) return;
        if (returnSelectionRef) {
          const { from, to } = active.editor.state.selection;
          returnSelectionRef.current = {
            nodeID,
            canvasID,
            epoch: client.getDocumentEpoch(),
            from,
            to,
          };
        }
        onStartReferenceSelection();
      }),
    onDisconnect: (edgeID) => {
      const graph = client.getSnapshot().document;
      if (
        !graph ||
        !graph.connections.some(
          (edge) => edge.id === edgeID && edge.toNodeId === nodeID,
        ) ||
        !client.inputs.canAcceptAudioConnection(nodeID)
      )
        return false;
      const next = {
        ...graph,
        ...removeCanvasReferences(graph.nodes, graph.connections, {
          connectionIds: new Set([edgeID]),
        }),
      };
      if (!client.canAccept(next)) return false;
      client.change(next, true);
      return (
        client
          .getSnapshot()
          .document?.connections.every((edge) => edge.id !== edgeID) === true
      );
    },
    onMotion:
      capability === "video" && view.writable && !view.migration
        ? () => motionButton.current?.click()
        : undefined,
    subjectSources: canvasSubjectSources(view.document?.nodes ?? [], canvasID),
    incomingSources: (view.document?.connections ?? [])
      .filter(
        (edge) =>
          edge.toNodeId === nodeID &&
          !(drama?.kind === "character" && edge.fromNodeId === drama.audioID),
      )
      .sort(
        (a, b) => (a.documentData?.order ?? 0) - (b.documentData?.order ?? 0),
      )
      .flatMap((edge): CanvasLinkedReferenceSource[] => {
        const source = view.document?.nodes.find(
          (item) => item.id === edge.fromNodeId,
        );
        if (!source) return [];
        const port =
          edge.documentData && canvasInputPort(edge.documentData.toPortId);
        const kind = port?.source ?? String(source.type);
        const identity = {
          edgeID: edge.id,
          nodeID: source.id,
          title: source.title,
        };
        if (kind === "text")
          return [
            { ...identity, kind, text: source.metadata?.content?.trim() },
          ];
        if (kind !== "image" && kind !== "video" && kind !== "audio") return [];
        const files = edge.documentData
          ? canvasEdgeReferenceFiles(source, edge.documentData)
          : source.documentData?.fileReferences?.filter(
              (file) => file.purpose === "CONTENT",
            );
        const assetIDs = [...new Set(files?.map((file) => file.fileId))];
        return assetIDs.length
          ? assetIDs.map((assetID) => ({ ...identity, kind, assetID }))
          : [{ ...identity, kind }];
      }),
  };
  const resultIdentity = () => {
    const current = client
      .getSnapshot()
      .document?.nodes.find((item) => item.id === nodeID);
    const epoch = client.getDocumentEpoch();
    if (!current || !client.getSnapshot().writable || !epoch)
      throw new Error("结果目标已删除或不可编辑");
    return canonical({
      epoch,
      type: current.type,
      text: current.metadata?.richText ?? current.metadata?.content ?? "",
      files: current.documentData?.fileReferences ?? [],
    });
  };
  const adoptResult = async (
    load: (
      signal: AbortSignal,
    ) => Promise<
      (current: NonNullable<typeof node>) => NonNullable<typeof node>
    >,
  ) => {
    const owner = resultOwner.current;
    if (
      !owner ||
      owner.client !== client ||
      owner.nodeID !== nodeID ||
      owner.projectID !== projectID
    )
      throw new Error("采用入口已关闭，请重新打开节点");
    const before = resultIdentity();
    const read = client.beginResultRead(() => {
      if (resultIdentity() !== before)
        throw new Error("节点结果已变化，请重新确认采用");
    }, owner.controller.signal);
    let update;
    try {
      update = await load(read.signal);
      read.check();
    } catch (error) {
      read.signal.throwIfAborted();
      if (error instanceof RequestError && error.code === "invalid_receipt")
        throw new Error("结果素材不可用", { cause: error });
      throw error;
    } finally {
      read.release();
    }
    const graph = client.getSnapshot().document;
    if (!graph) throw new Error("节点结果已变化，请重新确认采用");
    const next = {
      ...graph,
      nodes: graph.nodes.map((item) =>
        item.id === nodeID ? update(item) : item,
      ),
    };
    client.applyNodeResult(next, nodeID);
    const expected = resultIdentity();
    await client.waitForSaved(() => {
      if (resultIdentity() !== expected)
        throw new Error("节点结果再次变化，请核对保存结果");
    });
  };
  const skillKind =
    capability === "image" || capability === "video" ? capability : undefined;
  const skillsAvailable = Boolean(
    skillKind && ownerKey && view.writable && !view.migration,
  );
  async function copyPrompt() {
    const current = editor.current;
    if (current?.composing) {
      toast.info("请先完成输入");
      return;
    }
    const text = current?.editor.getText({ blockSeparator: "\n" });
    if (!text?.trim()) {
      toast.info("暂无可复制的提示词");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success("提示词已复制");
    } catch {
      toast.error("剪贴板不可用，请检查浏览器权限。");
    }
  }
  function openSkills() {
    const epoch = client.getDocumentEpoch();
    if (!skillKind || !epoch || !editor.current || editor.current.composing)
      return;
    setSkillTarget({
      nodeID,
      epoch,
      kind: skillKind,
      draft: editor.current.snapshot().draft,
    });
  }
  return (
    <Collapsible
      ref={panel}
      open={cinemaOpen}
      onOpenChange={(open) => {
        focusCinemaToggle.current = true;
        setCinemaOpen(open);
      }}
      className={cn("canvas-formal-generator", styles.generator)}
      data-cinema-collapsed={(!!skillKind && !cinemaOpen) || undefined}
      data-expanded={expanded || undefined}
      data-capability={capability}
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
    >
      <FeedbackToast
        message={recoveryError || retained?.reason || ""}
        action={
          retained && view.writable
            ? {
                label: "恢复本页草稿",
                onClick: () => {
                  try {
                    client.inputs.resolve(nodeID, "local");
                    setRecoveryError("");
                  } catch (cause) {
                    setRecoveryError(
                      cause instanceof Error ? cause.message : "草稿尚未恢复",
                    );
                  }
                },
              }
            : undefined
        }
        cancel={
          retained && view.writable
            ? {
                label: "使用已保存版本",
                onClick: () => client.inputs.resolve(nodeID, "server"),
              }
            : undefined
        }
      />
      {nodeControls}
      <CanvasSubjectConnectionBar graph={view.document} nodeID={nodeID} />
      <RichGeneration
        key={`${canvasID}/${nodeID}`}
        projectID={projectID}
        seed={{
          prompt: "",
          capability,
          source: { canvas_id: canvasID, node_id: nodeID },
        }}
        presentation="canvas"
        onSkillShortcut={skillsAvailable ? openSkills : undefined}
        headerActions={
          <ButtonGroup
            orientation={null}
            aria-label="提示词操作"
            className={styles.actions}
          >
            {skillKind && !cinemaOpen && (
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-cinema-show
                  aria-label="展开导演工具箱"
                  title="展开导演工具箱"
                >
                  <Clapperboard data-icon="inline-start" />
                </Button>
              </CollapsibleTrigger>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="复制提示词"
              title="复制提示词"
              disabled={
                !input.document.content.some((block) =>
                  block.content?.some((part) =>
                    part.type === "text"
                      ? part.text.trim()
                      : part.type !== "hardBreak",
                  ),
                )
              }
              onClick={() => void copyPrompt()}
            >
              <Copy data-icon="inline-start" />
            </Button>
            <Button
              ref={expandButton}
              type="button"
              variant="ghost"
              size="icon-xs"
              data-generator-expand
              aria-expanded={expanded}
              aria-label={expanded ? "收起提示词编辑器" : "展开提示词编辑器"}
              title={expanded ? "收起提示词编辑器" : "展开提示词编辑器"}
              onClick={() => {
                setExpanded(!expanded);
                if (!expanded)
                  editor.current?.editor.commands.focus(undefined, {
                    scrollIntoView: false,
                  });
              }}
            >
              {expanded ? (
                <Minimize2 data-icon="inline-start" />
              ) : (
                <Maximize2 data-icon="inline-start" />
              )}
            </Button>
          </ButtonGroup>
        }
        reviewQuote={isShotVideo(node, view.dto?.kind)}
        onOperationReady={operationReady}
        canvasToolbar={
          skillKind ? (
            <CollapsibleContent forceMount hidden={!cinemaOpen}>
              <CanvasCinemaKitBar
                client={client}
                nodeID={nodeID}
                motionButtonRef={motionButton}
              />
            </CollapsibleContent>
          ) : undefined
        }
        canvas={owner}
        onAdopt={async (assetID, kind) => {
          if (kind !== capability || kind === "text")
            throw new Error("结果类型与节点不一致");
          await adoptResult(async (signal) => {
            const { asset, url } = await readProjectMediaPreview(
              projectID,
              assetID,
              signal,
              { expected: { kind } },
            );
            return (current) =>
              replaceCanvasNodeAsset(
                current,
                kind === "image"
                  ? {
                      kind,
                      title: current.title,
                      fileId: assetID,
                      fileVersion: String(asset.revision),
                      dataUrl: url,
                      width: asset.width,
                      height: asset.height,
                    }
                  : {
                      kind: kind as "video" | "audio",
                      title: current.title,
                      fileId: assetID,
                      fileVersion: String(asset.revision),
                      url,
                    },
              );
          });
        }}
        onAdoptText={async (operationID, outputID) => {
          if (capability !== "text") throw new Error("此节点不能采用文字结果");
          await adoptResult(async (signal) => {
            const task = requireTask(
              await getOperation(
                { id: operationID, project_id: projectID },
                { signal },
              ),
              projectID,
            );
            const output = task.outputs?.find((item) => item.id === outputID);
            if (
              task.status !== "completed" ||
              output?.kind !== "json" ||
              output.moderation_status !== "passed" ||
              output.text_truncated ||
              !output.text
            )
              throw new Error("文字结果尚未就绪");
            const text = output.text;
            return (current) => withGeneratedText(current, text);
          });
        }}
      />
      {skillTarget &&
        ownerKey &&
        skillTarget.nodeID === nodeID &&
        skillTarget.kind === capability && (
          <PromptSkillDialog
            ownerKey={ownerKey}
            projectID={projectID}
            canvasID={canvasID}
            kind={skillTarget.kind}
            source={skillTarget.draft}
            writable={view.writable && !view.migration}
            onClose={() => setSkillTarget(null)}
            onApply={(draft) => {
              const current = editor.current;
              const latest = client.getSnapshot();
              if (
                !current ||
                current.composing ||
                !latest.writable ||
                latest.migration ||
                latest.inputDrafts[nodeID]?.reason ||
                !latest.document?.nodes.some(
                  (n) => n.id === nodeID && n.type === skillTarget.kind,
                ) ||
                client.getDocumentEpoch() !== skillTarget.epoch ||
                canonical(current.snapshot().draft) !==
                  canonical(skillTarget.draft)
              )
                throw new Error(
                  "节点输入或编辑权限已变化，请重新打开技能并核对草稿。",
                );
              if (!current.adoptDraft(draft))
                throw new Error("提示词未能写入当前节点。");
              if (!client.inputs.change(nodeID, draft, true))
                throw new Error("生成输入尚未保存，请检查节点草稿。");
              setSkillTarget(null);
            }}
          />
        )}
    </Collapsible>
  );
}
