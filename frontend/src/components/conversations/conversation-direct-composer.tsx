"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { SlidersHorizontal } from "lucide-react";
import {
  creationCapability,
  creationComposer,
  creationTypes,
  type CreationType,
} from "@/components/generation/creation-types";
import { CreationTypeFields } from "@/components/generation/creation-type-fields";
import { CreationEntryPrompt } from "@/components/generation/creation-entry-prompt";
import { ReferenceStack } from "@/components/generation/reference-stack";
import type { ConversationComposerHandle } from "./conversation-composer";
import type { Task } from "@/components/generation/contracts";
import type { ComposerSession } from "@/components/generation/composer-session";
import { ReferenceRoleSlot } from "@/components/generation/reference-role-slot";
import { ComposerToolbarPopover } from "@/components/generation/composer-toolbar";
import styles from "./conversation-direct-composer.module.css";
import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import type { Project } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import {
  ComposerBar,
  ComposerToolbar,
  ComposerActions,
  ComposerSend,
  ComposerAttachments,
} from "@/components/ui/assistant-ui/elements/composer";

const RichGeneration = dynamic(() =>
  import("@/components/generation/rich-generation").then(
    (m) => m.RichGeneration,
  ),
);

export type DirectReferenceTarget = Pick<
  ConversationComposerHandle,
  "attachReference" | "focusPrompt"
>;
export type DirectReuse = {
  type: Exclude<CreationType, "agent">;
  task: Task;
  review: boolean;
};

export function ConversationDirectComposer({
  type,
  contextKey,
  project,
  draft,
  draftID,
  onChange,
  onDraftReady,
  onOperationReady,
  settledOperations,
  reuse,
  onLock,
  onCloseGuard,
  onChooseProject,
  typeControl,
  projectSetting,
  settingsTriggerId,
  onApplyExampleReady,
  onReferenceTarget,
}: {
  type: Exclude<CreationType, "agent">;
  contextKey: string;
  project: Project | null;
  draft?: PromptDraft;
  draftID?: string;
  onChange: (draft: PromptDraft) => void;
  onDraftReady: (id: string) => void;
  onOperationReady?: (operationID: string, draftID: string) => void;
  settledOperations?: ReadonlySet<string>;
  reuse?: DirectReuse;
  onLock: (locked: boolean) => void;
  onCloseGuard: (guard: (() => Promise<boolean>) | null) => void;
  onChooseProject: () => void;
  typeControl: ReactNode;
  projectSetting?: ReactNode;
  settingsTriggerId?: string;
  onReferenceTarget?: (target: DirectReferenceTarget | null) => void;
  onApplyExampleReady?: (apply: ((prompt: string) => void) | null) => void;
}) {
  const [empty] = useState(() => {
    const value = emptyPromptDraft();
    if (type === "audio") value.mode = "omni_audio";
    return value;
  });
  const [initialDraftID] = useState(draftID);
  const [initialReuse] = useState(reuse);
  const [initialComposer] = useState(() =>
    creationComposer(type, draft ?? empty),
  );
  const [editorSession, setEditorSession] = useState<ComposerSession | null>(
    null,
  );
  const locked = useRef(false);
  const handleLock = useCallback(
    (value: boolean) => {
      locked.current = value;
      onLock(value);
    },
    [onLock],
  );
  useEffect(() => {
    if (!editorSession || (type !== "image" && type !== "video")) return;
    onReferenceTarget?.({
      attachReference(reference) {
        if (
          locked.current ||
          editorSession.editor.isDestroyed ||
          editorSession.pendingTarget ||
          editorSession.composing
        )
          return false;
        if (type === "image" && reference.mediaKind !== "image") return false;
        return editorSession.insertReference(reference, false);
      },
      focusPrompt() {
        if (!editorSession.editor.isDestroyed)
          editorSession.editor.commands.focus("end");
      },
    });
    onApplyExampleReady?.((prompt) => {
      const editor = editorSession.editor;
      if (
        !prompt.trim() ||
        locked.current ||
        editor.isDestroyed ||
        !editor.isEditable ||
        editorSession.composing ||
        editorSession.pendingTarget
      )
        return;
      const present = editorSession
        .snapshot()
        .draft.document.content.some(
          (paragraph) =>
            paragraph.content
              ?.map((node) => (node.type === "text" ? node.text : "\n"))
              .join("") === prompt,
        );
      const chain = editor.chain().focus("end", { scrollIntoView: false });
      if (!present) {
        const text = { type: "text", text: prompt };
        chain.insertContent(
          editor.isEmpty ? text : { type: "paragraph", content: [text] },
        );
      }
      chain.run();
    });
    return () => {
      onApplyExampleReady?.(null);
      onReferenceTarget?.(null);
    };
  }, [editorSession, type, onApplyExampleReady, onReferenceTarget]);
  const value = draft ?? empty;
  const mode = creationTypes.find((item) => item.id === type)!;
  const settings = projectSetting && (
    <ComposerToolbarPopover
      label="创作设置"
      triggerId={settingsTriggerId}
      icon={<SlidersHorizontal aria-hidden />}
      value={<span className="max-sm:sr-only">创作设置</span>}
      chevron={false}
      width="compact"
    >
      {projectSetting}
    </ComposerToolbarPopover>
  );
  if (project) {
    return (
      <div className={styles.surface} data-creation-type={type}>
        <RichGeneration
          projectID={project.id}
          seed={{
            project,
            capability: creationCapability(type),
            creationType: type,
            prompt: "",
            composer: initialComposer,
            reuse: initialReuse?.task,
          }}
          draftID={initialDraftID}
          presentation="conversation"
          headerActions={typeControl}
          projectControl={settings}
          onLock={handleLock}
          onComposerSession={setEditorSession}
          onDraftReady={onDraftReady}
          onOperationReady={onOperationReady}
          handoffOnOperationReady={!!onOperationReady && !settledOperations}
          settledOperations={settledOperations}
          reviewReuse={!!initialReuse?.review && !initialDraftID}
          onCloseGuard={onCloseGuard}
        />
      </div>
    );
  }
  const acceptsReferences =
    type === "image" ||
    type === "video" ||
    (type === "audio" && value.mode === "omni_audio");
  const paired = type === "avatar" || type === "motion";
  const hasText = value.document.content.some((p) =>
    p.content?.some((node) => node.type === "text" && node.text.trim()),
  );
  return (
    <div className={styles.surface} data-creation-type={type}>
      <ComposerBar role="group" className="min-w-0">
        <div className="creation-editor-body">
          {acceptsReferences && (
            <ComposerAttachments className="creation-reference-tools">
              <ReferenceStack
                entries={[]}
                addLabel={type === "video" ? "参考内容" : "上传参考"}
                onAdd={onChooseProject}
                onSelect={() => {}}
                onRemove={() => {}}
              />
            </ComposerAttachments>
          )}
          {paired && (
            <ComposerAttachments className="creation-reference-tools">
              <ReferenceRoleSlot
                role="character_image"
                onClick={onChooseProject}
              />
              <ReferenceRoleSlot
                role={type === "avatar" ? "driving_audio" : "driving_video"}
                onClick={onChooseProject}
              />
            </ComposerAttachments>
          )}
          {type !== "motion" && (
            <CreationEntryPrompt
              label="提示词"
              onReady={setEditorSession}
              draft={value}
              contextKey={contextKey}
              placeholder={
                type === "audio" && value.mode === "omni_audio"
                  ? "输入台词并描述声音，或上传参考音频。"
                  : mode.placeholder
              }
              onChange={onChange}
              onSubmit={() => {
                if (hasText) onChooseProject();
              }}
            />
          )}
        </div>
        <ComposerToolbar
          role="group"
          aria-label="生成工具"
          className="creation-tools"
        >
          <div className="creation-primary-tools">{typeControl}</div>
          {(type === "music" || type === "audio") && (
            <ComposerToolbarPopover
              label={type === "music" ? "音乐设置" : "配音设置"}
              value={
                type === "music"
                  ? value.params.music_mode === "instrumental"
                    ? "纯音乐"
                    : "歌曲"
                  : value.mode === "omni_audio"
                    ? "全能配音"
                    : "文本朗读"
              }
            >
              <CreationTypeFields
                type={type}
                draft={value}
                onChange={onChange}
                onUnavailable={onChooseProject}
              />
            </ComposerToolbarPopover>
          )}
          {(type === "audio" || type === "avatar") && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-size="toolbar"
              onClick={onChooseProject}
            >
              {type === "audio" ? "音色库" : "文本驱动"}
            </Button>
          )}
          {settings}
          <ComposerActions role="group">
            <ComposerSend
              idle={!hasText}
              streaming={false}
              disabled={!hasText}
              aria-label="生成"
              onClick={onChooseProject}
            />
          </ComposerActions>
        </ComposerToolbar>
      </ComposerBar>
    </div>
  );
}
