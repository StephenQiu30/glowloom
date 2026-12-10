"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { ArrowUp, Box, ChevronDown, SlidersHorizontal } from "lucide-react";
import {
  creationCapability,
  creationComposer,
  creationTypes,
  type CreationType,
} from "@/components/generation/creation-types";
import { CreationTypeFields } from "@/components/generation/creation-type-fields";
import { CreationEntryPrompt } from "@/components/generation/creation-entry-prompt";
import { ReferenceStack } from "@/components/generation/reference-stack";
import type { ComposerSession } from "@/components/generation/composer-session";
import { ReferenceRoleSlot } from "@/components/generation/reference-role-slot";
import {
  ComposerToolbar,
  ComposerToolbarButton,
  ComposerToolbarActions,
  ComposerToolbarPopover,
} from "@/components/generation/composer-toolbar";
import styles from "./conversation-direct-composer.module.css";
import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import type { Project } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import { InputGroupAddon } from "@/components/ui/input-group";
import { ComposerInputGroup } from "@/components/generation/composer-input-group";

const RichGeneration = dynamic(() =>
  import("@/components/generation/rich-generation").then(
    (m) => m.RichGeneration,
  ),
);

export function ConversationDirectComposer({
  type,
  contextKey,
  project,
  draft,
  draftID,
  onChange,
  onDraftReady,
  onLock,
  onCloseGuard,
  onChooseProject,
  typeControl,
  projectSetting,
  onApplyExampleReady,
}: {
  type: Exclude<CreationType, "agent">;
  contextKey: string;
  project: Project | null;
  draft?: PromptDraft;
  draftID?: string;
  onChange: (draft: PromptDraft) => void;
  onDraftReady: (id: string) => void;
  onLock: (locked: boolean) => void;
  onCloseGuard: (guard: (() => Promise<boolean>) | null) => void;
  onChooseProject: () => void;
  typeControl: ReactNode;
  projectSetting?: ReactNode;
  onApplyExampleReady?: (apply: ((prompt: string) => void) | null) => void;
}) {
  const [empty] = useState(() => {
    const value = emptyPromptDraft();
    if (type === "audio") value.mode = "omni_audio";
    return value;
  });
  const [initialDraftID] = useState(draftID);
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
    return () => onApplyExampleReady?.(null);
  }, [editorSession, type, onApplyExampleReady]);
  const value = draft ?? empty;
  const mode = creationTypes.find((item) => item.id === type)!;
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
          }}
          draftID={initialDraftID}
          presentation="conversation"
          headerActions={typeControl}
          projectControl={projectSetting}
          onLock={handleLock}
          onComposerSession={setEditorSession}
          onDraftReady={onDraftReady}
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
      <ComposerInputGroup className="creation-input-surface creation-composer">
        <div className="creation-editor-body">
          {acceptsReferences && (
            <InputGroupAddon
              align="inline-start"
              className="creation-reference-tools"
            >
              <ReferenceStack
                entries={[]}
                addLabel={type === "video" ? "参考内容" : "上传参考"}
                onAdd={onChooseProject}
                onSelect={() => {}}
                onRemove={() => {}}
              />
            </InputGroupAddon>
          )}
          {paired && (
            <InputGroupAddon
              align="inline-start"
              className="creation-reference-tools"
            >
              <ReferenceRoleSlot
                role="character_image"
                onClick={onChooseProject}
              />
              <ReferenceRoleSlot
                role={type === "avatar" ? "driving_audio" : "driving_video"}
                onClick={onChooseProject}
              />
            </InputGroupAddon>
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
        <ComposerToolbar aria-label="生成工具" className="creation-tools">
          <div className="creation-primary-tools">
            {typeControl}
            <ComposerToolbarButton
              aria-label="生成模型"
              onClick={onChooseProject}
            >
              <Box aria-hidden="true" /> 选择模型{" "}
              <ChevronDown aria-hidden="true" />
            </ComposerToolbarButton>
          </div>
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
          {(type === "image" || type === "video") && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-size="toolbar"
              onClick={onChooseProject}
            >
              <SlidersHorizontal data-icon="inline-start" />
              生成参数
            </Button>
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
          {projectSetting}
          <ComposerToolbarActions>
            <ComposerToolbarButton
              variant="default"
              size="icon"
              className="rounded-full"
              disabled={!hasText}
              aria-label="生成"
              onClick={onChooseProject}
            >
              <ArrowUp />
            </ComposerToolbarButton>
          </ComposerToolbarActions>
        </ComposerToolbar>
      </ComposerInputGroup>
    </div>
  );
}
