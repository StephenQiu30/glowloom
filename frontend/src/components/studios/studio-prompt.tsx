"use client";

import { useId, useState } from "react";
import type { ComposerSession } from "@/components/generation/composer-session";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { PromptEditor } from "@/components/generation/prompt-editor";

export function StudioPrompt({
  label,
  placeholder,
  disabled = false,
  onEditorChange,
  onTextChange,
  onSkillShortcut,
}: {
  label: string;
  placeholder: string;
  disabled?: boolean;
  onEditorChange: (session: ComposerSession | null) => void;
  onSkillShortcut?: () => void;
  onTextChange?: (text: string) => void;
}) {
  const id = useId();
  const [initialDraft] = useState(emptyPromptDraft);

  return (
    <div className="flex h-28 min-w-0 flex-col @2xl:h-46 [&>*]:min-h-0">
      <PromptEditor
        label={label}
        contextKey={id}
        replicaId={id}
        draft={initialDraft}
        editable={!disabled}
        className="inline-prompt-editor h-full"
        placeholder={placeholder}
        onSkillShortcut={onSkillShortcut}
        onReady={onEditorChange}
        onDispose={() => onEditorChange(null)}
        onChange={
          onTextChange &&
          (({ draft }, transaction) => {
            if (!transaction?.docChanged) return;
            onTextChange(
              draft.document.content
                .map((block) =>
                  (block.content ?? [])
                    .map((inline) =>
                      inline.type === "text"
                        ? inline.text
                        : inline.type === "hardBreak"
                          ? "\n"
                          : "",
                    )
                    .join(""),
                )
                .join("\n"),
            );
          })
        }
      />
    </div>
  );
}
