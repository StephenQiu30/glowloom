import {
  CollaborationSession,
  type ServiceGraph,
  richTextSchema,
} from "@glowloom/canvas";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import type * as Y from "yjs";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import type { Transaction } from "@tiptap/pm/state";
import { DOMParser as PromptDOMParser } from "@tiptap/pm/model";
import type { ComposerSession } from "@/components/generation/composer-session";

import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json.ts";

import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import {
  validatePromptDraft,
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
export type RetainedCanvasInput = {
  draft: PromptDraft;
  baseline: PromptDraft | null;
  reason: string;
};
const inputFingerprint = (draft: API.CanvasDraft | undefined) =>
  canvasGraphFingerprint(
    draft
      ? {
          composer: draft.composer ?? null,
          prompt: draft.prompt ?? "",
          negative_prompt: draft.negative_prompt ?? "",
          aspect_ratio: draft.aspect_ratio ?? "",
          candidate_count: draft.candidate_count ?? 0,
        }
      : null,
  );
const composerFingerprint = (draft: unknown) =>
  canvasGraphFingerprint(draft ?? null);
const readableInput = (composer: ComposerSession) => {
  const draft = composer.snapshot().draft;
  if (!composer.composing || composer.editor.isDestroyed) return draft;
  try {
    // IME can update the visible DOM before ProseMirror emits its transaction.
    draft.document = PromptDOMParser.fromSchema(composer.editor.schema)
      .parse(composer.editor.view.dom, { preserveWhitespace: "full" })
      .toJSON();
    validatePromptDraft(draft);
    return draft;
  } catch {
    return composer.snapshot().draft;
  }
};
type InputView = {
  inputDrafts: Record<string, RetainedCanvasInput>;
  document: CanvasEditorState | null;
  writable: boolean;
};
export class CanvasInputs {
  constructor(
    private readonly host: {
      canvasID: () => string;
      waitForSaved: (check: () => void) => Promise<API.DocumentDTO>;
      confirmed: (dto: API.DocumentDTO) => boolean;
      view: () => InputView;
      session: () => CollaborationSession<ServiceGraph> | null;
      disposed: () => boolean;
      gesture: () => boolean;
      canAccept: (state: CanvasEditorState) => boolean;
      changeOneNode: (state: CanvasEditorState, id: string) => void;
      emit: (patch: Pick<InputView, "inputDrafts">) => void;
    },
  ) {}
  private get session() {
    return this.host.session();
  }
  private get view() {
    return this.host.view();
  }
  private inputGuards = new Map<string, () => boolean>();
  private inputBindings = new Map<
    string,
    {
      composer: ComposerSession;
      baseline: PromptDraft | null;
      cleanEditor: string;
      applying: boolean;
      conflict: boolean;
      cleanup: () => void;
    }
  >();
  private refreshingInputs = false;
  registerGuard = (nodeID: string, guard: () => boolean) => {
    this.inputGuards.set(nodeID, guard);
    return () => {
      if (this.inputGuards.get(nodeID) === guard)
        this.inputGuards.delete(nodeID);
    };
  };
  drafts(): Record<string, RetainedCanvasInput> {
    if (!this.session) return this.view.inputDrafts;
    const drafts: Record<string, RetainedCanvasInput> = {};
    for (const id of Object.keys(this.session.forms)) {
      const draft = this.read(id);
      if (draft) drafts[id] = draft;
    }
    return drafts;
  }
  read = (nodeID: string): RetainedCanvasInput | null => {
    const form = this.session?.forms[nodeID] as
      { canvasInput?: RetainedCanvasInput } | undefined;
    return structuredClone(
      this.session
        ? (form?.canvasInput ?? null)
        : (this.view.inputDrafts[nodeID] ?? null),
    );
  };
  retain = (
    nodeID: string,
    input: PromptDraft,
    baseline: PromptDraft | null = null,
    reason = "生成输入尚未同步",
  ) => {
    if (this.host.disposed()) return;
    validatePromptDraft(input);
    const retained = {
      draft: structuredClone(input),
      baseline: structuredClone(baseline),
      reason,
    };
    if (
      composerFingerprint(this.read(nodeID)) === composerFingerprint(retained)
    )
      return;
    if (this.session && !this.session.closed) {
      const previous = this.session.forms[nodeID];
      this.session.setForms({
        ...this.session.forms,
        [nodeID]: {
          ...(previous && typeof previous === "object" ? previous : {}),
          canvasInput: retained,
        },
      });
    } else
      this.host.emit({
        inputDrafts: { ...this.view.inputDrafts, [nodeID]: retained },
      });
  };
  private clearInputDraft(nodeID: string) {
    if (!this.session || !this.read(nodeID)) return;
    const forms = { ...this.session.forms };
    const form = { ...(forms[nodeID] as Record<string, unknown> | undefined) };
    delete form.canvasInput;
    if (Object.keys(form).length) forms[nodeID] = form;
    else delete forms[nodeID];
    this.session.setForms(forms);
  }
  /** Explicit conflict resolution; no automatic replay over a collaborator's input. */
  resolve = (nodeID: string, choice: "server" | "local") => {
    const retained = this.read(nodeID);
    if (!retained) return true;
    const binding = this.inputBindings.get(nodeID);
    if (binding?.composer.composing) throw new Error("请先结束输入法编辑");
    const authoritative = this.view.document?.nodes.find(
      (node) => node.id === nodeID,
    )?.serviceData?.config?.draft?.composer as PromptDraft | undefined;
    if (!authoritative)
      throw new Error("节点已删除或不可访问，本页草稿继续保留");
    const input = choice === "server" ? authoritative : retained.draft;
    if (
      choice === "local" &&
      (!this.view.writable ||
        !this.view.document ||
        !this.host.canAccept(this.view.document))
    )
      throw new Error("当前无法重新提交，本页草稿继续保留");
    if (binding) {
      if (binding.composer.editor.isDestroyed)
        throw new Error("请重新打开生成输入");
      const doc = binding.composer.editor.schema.nodeFromJSON(input.document);
      const tr = binding.composer.editor.state.tr.replaceWith(
        0,
        binding.composer.editor.state.doc.content.size,
        doc.content,
      );
      binding.applying = true;
      try {
        if (!binding.composer.applyAuthoritative(input, tr))
          throw new Error("输入仍在编辑，本页草稿继续保留");
        binding.baseline = structuredClone(authoritative);
        binding.cleanEditor = composerFingerprint(input);
        binding.conflict = false;
      } finally {
        binding.applying = false;
      }
    }
    if (choice === "local") return this.change(nodeID, input);
    this.clearInputDraft(nodeID);
    return true;
  };
  editing() {
    return (
      this.host.gesture() ||
      [...this.inputGuards.values()].some((guard) => !guard()) ||
      !!this.session?.text.hasDraft()
    );
  }
  hasUnsubmitted() {
    return [...this.inputBindings.values()].some((binding) => {
      if (binding.composer.editor.isDestroyed) return false;
      return (
        composerFingerprint(readableInput(binding.composer)) !==
        binding.cleanEditor
      );
    });
  }
  change = (nodeID: string, input: PromptDraft, materializeEmpty = false) => {
    validatePromptDraft(input);
    const binding = this.inputBindings.get(nodeID);
    if (binding?.applying) return true;
    const graph = this.view.document;
    const node = graph?.nodes.find((item) => item.id === nodeID);
    // Boot emits the initial snapshot even in read-only mode. It is not an edit.
    if (
      !this.read(nodeID) &&
      node?.serviceData &&
      composerFingerprint(
        node.serviceData.config?.draft?.composer ??
          (materializeEmpty ? null : emptyPromptDraft()),
      ) === composerFingerprint(input)
    )
      return true;
    if (
      binding?.conflict ||
      this.editing() ||
      !graph ||
      !node?.serviceData ||
      !this.host.canAccept(graph)
    ) {
      this.retain(
        nodeID,
        input,
        binding?.baseline ?? null,
        binding?.conflict
          ? "其他协作者已修改生成输入，请先处理本页草稿"
          : "生成输入当前不可提交，已保留本页草稿",
      );
      return false;
    }
    if (
      composerFingerprint(node.serviceData.config?.draft?.composer) ===
      composerFingerprint(input)
    ) {
      this.clearInputDraft(nodeID);
      return true;
    }
    const group = node.documentData?.parameters?.values?.assetSync;
    const previous = node.serviceData.config?.draft?.composer;
    const syncText = (item: CanvasNodeData) => {
      if (
        typeof group !== "string" ||
        !group ||
        item.type !== "image" ||
        item.documentData?.parameters?.values?.assetSync !== group ||
        !previous ||
        previous.references?.length ||
        input.references.length
      )
        return item;
      const service = item.serviceData;
      const draft = service?.config?.draft;
      const peer = draft?.composer;
      if (
        !service ||
        !peer ||
        peer.references?.length ||
        !this.canUpdateComposer(item.id) ||
        canvasGraphFingerprint(peer.document) !==
          canvasGraphFingerprint(previous.document)
      )
        return item;
      return {
        ...item,
        serviceData: {
          ...service,
          config: {
            ...service.config,
            draft: {
              ...draft,
              composer: {
                ...peer,
                document: structuredClone(
                  input.document,
                ) as unknown as API.PromptDraft["document"],
              },
            },
          },
        },
      };
    };
    this.host.changeOneNode(
      {
        ...graph,
        nodes: graph.nodes.map((item) =>
          item.id !== nodeID
            ? syncText(item)
            : {
                ...item,
                serviceData: {
                  ...item.serviceData!,
                  config: {
                    ...item.serviceData!.config,
                    draft: {
                      composer: structuredClone(
                        input,
                      ) as unknown as API.PromptDraft,
                      prompt: "",
                      negative_prompt: "",
                      aspect_ratio: "",
                      candidate_count: 0,
                    },
                  },
                },
              },
        ),
      },
      nodeID,
    );
    const current = this.view.document?.nodes.find((item) => item.id === nodeID)
      ?.serviceData?.config?.draft?.composer;
    if (composerFingerprint(current) !== composerFingerprint(input)) {
      this.retain(
        nodeID,
        input,
        binding?.baseline ?? null,
        "生成输入未能写入画布，已保留本页草稿",
      );
      return false;
    }
    if (binding) {
      binding.baseline = structuredClone(input);
      binding.cleanEditor = composerFingerprint(input);
    }
    this.clearInputDraft(nodeID);
    return true;
  };
  bind = (
    nodeID: string,
    composer: ComposerSession,
    serverDraft?: PromptDraft | null,
  ) => {
    if (this.host.disposed()) return () => {};
    this.inputBindings.get(nodeID)?.cleanup();
    const boundNode = this.view.document?.nodes.find(
      (node) => node.id === nodeID,
    );
    const baseline =
      (serverDraft === undefined
        ? boundNode?.serviceData?.config?.draft?.composer
        : serverDraft) ?? (boundNode ? emptyPromptDraft() : null);
    if (baseline) validatePromptDraft(baseline);
    const binding = {
      composer,
      baseline: structuredClone(baseline ?? null),
      cleanEditor: composerFingerprint(readableInput(composer)),
      applying: false,
      conflict: !!this.read(nodeID),
      cleanup: () => {},
    };
    const unregister = this.registerGuard(
      nodeID,
      () =>
        !composer.editor.isDestroyed &&
        !composer.composing &&
        !composer.pendingTarget &&
        !composer
          .snapshot()
          .draft.references.some((reference) =>
            composer.referencePending(reference.id),
          ) &&
        !binding.conflict,
    );
    const protect = () => {
      if (binding.applying || composer.editor.isDestroyed) return;
      const draft = readableInput(composer);
      // A clean editor disappearing during undo has no unsaved input to retain.
      if (
        !composer.composing &&
        composerFingerprint(draft) === binding.cleanEditor
      )
        return;
      if (composer.composing || binding.conflict)
        this.retain(
          nodeID,
          draft,
          binding.baseline,
          binding.conflict
            ? "其他协作者已修改生成输入，请先处理本页草稿"
            : "输入法编辑尚未结束",
        );
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      const previous = transaction.getMeta("composer-display-defaults");
      if (previous && composerFingerprint(previous) === binding.cleanEditor)
        binding.cleanEditor = composerFingerprint(readableInput(composer));
      protect();
    };
    composer.editor.on("transaction", onTransaction);
    composer.editor.view.dom.addEventListener("input", protect);
    composer.editor.view.dom.addEventListener("compositionstart", protect);
    composer.editor.view.dom.addEventListener("compositionend", protect);
    binding.cleanup = () => {
      if (this.inputBindings.get(nodeID) !== binding) return;
      this.inputBindings.delete(nodeID);
      try {
        if (
          !composer.editor.isDestroyed &&
          composerFingerprint(readableInput(composer)) !== binding.cleanEditor
        )
          this.retain(
            nodeID,
            readableInput(composer),
            binding.baseline,
            "生成输入尚未同步，已保留本页草稿",
          );
        protect();
      } finally {
        unregister();
        composer.editor.off("transaction", onTransaction);
        if (!composer.editor.isDestroyed) {
          composer.editor.view.dom.removeEventListener("input", protect);
          composer.editor.view.dom.removeEventListener(
            "compositionstart",
            protect,
          );
          composer.editor.view.dom.removeEventListener(
            "compositionend",
            protect,
          );
        }
      }
    };
    this.inputBindings.set(nodeID, binding);
    this.refresh();
    return binding.cleanup;
  };
  refresh() {
    if (this.refreshingInputs) return;
    this.refreshingInputs = true;
    try {
      for (const [nodeID, binding] of this.inputBindings) {
        const { composer } = binding;
        if (binding.applying || composer.editor.isDestroyed) continue;
        const boundNode = this.view.document?.nodes.find(
          (node) => node.id === nodeID,
        );
        const next =
          boundNode?.serviceData?.config?.draft?.composer ??
          (boundNode ? emptyPromptDraft() : null);
        if (next) validatePromptDraft(next);
        const current = readableInput(composer);
        if (!next) {
          if (
            composer.composing ||
            composerFingerprint(current) !== binding.cleanEditor
          )
            this.retain(
              nodeID,
              current,
              binding.baseline,
              "节点已删除或不可访问，生成输入已保留",
            );
          binding.conflict = true;
          continue;
        }
        if (composerFingerprint(next) === composerFingerprint(current)) {
          binding.baseline = structuredClone(next);
          binding.cleanEditor = composerFingerprint(current);
          if (!composer.composing && !binding.conflict)
            this.clearInputDraft(nodeID);
          continue;
        }
        if (composerFingerprint(next) === composerFingerprint(binding.baseline))
          continue;
        if (
          composer.composing ||
          binding.conflict ||
          composerFingerprint(current) !== binding.cleanEditor
        ) {
          binding.conflict = true;
          this.retain(
            nodeID,
            current,
            binding.baseline,
            "其他协作者已修改生成输入，请先处理本页草稿",
          );
          continue;
        }
        const doc = composer.editor.schema.nodeFromJSON(next.document);
        const tr = composer.editor.state.tr.replaceWith(
          0,
          composer.editor.state.doc.content.size,
          doc.content,
        );
        binding.applying = true;
        try {
          if (composer.applyAuthoritative(next, tr)) {
            binding.baseline = structuredClone(next);
            binding.cleanEditor = composerFingerprint(next);
          }
        } finally {
          binding.applying = false;
        }
      }
    } finally {
      this.refreshingInputs = false;
    }
  }

  /** A quote may only consume an acknowledged input, never a local projection. */
  prepare = async (nodeID: string): Promise<API.InputSource> => {
    const initial = this.view.document?.nodes.find(
      (node) => node.id === nodeID,
    );
    if (!initial || !["text", "image", "video", "audio"].includes(initial.type))
      throw new Error("此节点不支持生成");
    if (!initial.serviceData?.config?.draft?.composer)
      throw new Error("请先完成生成输入的初始化");
    if (this.read(nodeID)) throw new Error("请先处理本页保留的生成输入");
    if (
      initial.serviceData.config.draft.composer.references?.some(
        (reference) => reference.source?.kind === "pending_upload",
      )
    )
      throw new Error("参考素材尚未上传完成，请完成或移除后再生成");
    const input = inputFingerprint(
      this.view.document?.nodes.find((node) => node.id === nodeID)?.serviceData
        ?.config?.draft,
    );
    const session = this.session;
    const epoch = session?.head.epoch;
    const checkInput = () => {
      if (this.session !== session || session?.head.epoch !== epoch)
        throw new Error("画布版本已切换，请重新检查生成输入");
      const current = this.view.document?.nodes.find(
        (node) => node.id === nodeID,
      );
      if (
        !current ||
        inputFingerprint(current.serviceData?.config?.draft) !== input
      )
        throw new Error("生成输入已变化，请重新提交");
    };
    const dto = await this.host.waitForSaved(checkInput);
    // Resolution of a promise yields to other input handlers before this resumes.
    checkInput();
    if (!this.host.confirmed(dto))
      throw new Error("画布已变化，请重新检查生成输入");
    const node = dto.nodes?.find((item) => item.id === nodeID);
    const canvasRevision = Number(dto.revision);
    if (
      !Number.isSafeInteger(canvasRevision) ||
      canvasRevision < 1 ||
      !Number.isSafeInteger(node?.input_revision) ||
      node!.input_revision! < 1 ||
      inputFingerprint(node?.config?.draft) !== input
    )
      throw new Error("生成输入的保存版本尚未确认");
    return {
      kind: "canvas_input",
      canvas_id: this.host.canvasID(),
      node_id: nodeID,
      canvas_revision: canvasRevision,
      input_revision: node!.input_revision!,
    };
  };
  /** Domain connections may replace only the target's settled composer input. */
  canUpdateComposer = (nodeID: string): boolean => {
    const node = this.view.document?.nodes.find((item) => item.id === nodeID);
    if (!node?.serviceData || !this.view.writable || this.read(nodeID))
      return false;
    try {
      if (this.inputGuards.get(nodeID)?.() === false) return false;
      const binding = this.inputBindings.get(nodeID);
      if (!binding) return true;
      const composer = binding.composer;
      if (
        binding.applying ||
        binding.conflict ||
        composer.editor.isDestroyed ||
        composer.composing ||
        composer.pendingTarget
      )
        return false;
      return (
        composerFingerprint(readableInput(composer)) === binding.cleanEditor
      );
    } catch {
      return false;
    }
  };
  canAcceptAudioConnection = this.canUpdateComposer;
  textBinding = (id: string) => this.session?.text.bind(id);
  applyResult(
    nodeID: string,
    node: CanvasNodeData,
    session: CollaborationSession<ServiceGraph>,
    undo: Y.UndoManager | null,
    archiving: boolean,
  ) {
    const binding = this.textBinding(nodeID);
    const document = node.metadata?.richText;
    if (
      !binding?.isAttached?.() ||
      !document ||
      this.view.inputDrafts[nodeID] ||
      session.textDrafts[nodeID] ||
      archiving
    )
      throw new Error("正文已变化，生成结果已保留在历史记录");
    undo?.stopCapturing();
    try {
      session.doc.transact(() => {
        prosemirrorJSONToYXmlFragment(
          richTextSchema,
          document.content,
          binding.fragment,
        );
        binding.markChanged();
      }, "local-canvas");
    } finally {
      undo?.stopCapturing();
    }
  }
  dispose() {
    let captureFailed = false;
    for (const binding of this.inputBindings.values()) {
      try {
        binding.cleanup();
      } catch {
        captureFailed = true;
      }
    }
    this.inputGuards.clear();
    return captureFailed;
  }
}
