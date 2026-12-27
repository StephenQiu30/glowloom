"use client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import {
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import type { CreationType } from "@/components/generation/creation-types";
import type { MediaPreferences } from "./conversation-media-preferences";
import { draftText } from "./conversation-state";
export interface ConversationSkillPin {
  skill_id: string;
  version: string;
  resource_hash: string;
  builtin_name?: string;
  role?: string;
}
export interface ConversationSettings {
  /** null explicitly restores automatic planning over a previous manual choice. */
  modelKey?: string | null;
  mediaPreferences?: MediaPreferences;
  skills: ConversationSkillPin[];
}
export interface DirectEditor {
  draftID: string;
  operationID: string;
  type: Exclude<CreationType, "agent">;
}
interface ConversationContextValue {
  ownerKey: string;
  listRevision: number;
  rememberSceneHandoff: (scope: string, canvasID: string) => void;
  consumeSceneHandoff: (scope: string, canvasID: string) => boolean;
  rememberEditor: (key: string, editor: DirectEditor) => void;
  readEditor: (key: string) => DirectEditor | undefined;
  changed: () => void;
  readDraft: (key: string) => PromptDraft | undefined;
  saveDraft: (key: string, draft: PromptDraft) => void;
  readSettings: (key: string) => ConversationSettings | undefined;
  saveSettings: (key: string, settings: ConversationSettings) => void;
}
const Context = createContext<ConversationContextValue | null>(null);
function guestText(draft: PromptDraft) {
  const result = emptyPromptDraft();
  result.document.content = draftText(draft)
    .split("\n")
    .map((text) => ({
      type: "paragraph",
      content: text ? [{ type: "text", text }] : [],
    }));
  return result;
}
/** Page-lifetime memory only. No browser database or private cross-owner cache. */
export function ConversationProvider({ children }: { children: ReactNode }) {
  const session = useOptionalSession(),
    space = useSpace();
  const ownerKey = `${session?.actor.id ?? "guest"}/${space.selected?.id ?? "none"}`;
  const [revision, setRevision] = useState(0);
  // One pending home-to-canvas navigation. A reload starts from the saved view.
  const pendingScene = useRef<{
    scope: string;
    canvasID: string;
    expires: number;
  } | null>(null);
  const memory = useRef({
    owner: ownerKey,
    drafts: new Map<string, PromptDraft>(),
    settings: new Map<string, ConversationSettings>(),
    editors: new Map<string, DirectEditor>(),
  });
  useEffect(() => {
    if (memory.current.owner === ownerKey) return;
    pendingScene.current = null;
    const drafts = memory.current.owner.startsWith("guest/")
      ? new Map(
          [...memory.current.drafts].map(([key, draft]) => [
            key,
            guestText(draft),
          ]),
        )
      : new Map<string, PromptDraft>();
    memory.current = {
      owner: ownerKey,
      drafts,
      settings: new Map(),
      editors: new Map(),
    };
  }, [ownerKey]);
  const value = useMemo<ConversationContextValue>(
    () => ({
      ownerKey,
      listRevision: revision,
      rememberSceneHandoff: (scope, canvasID) => {
        if (memory.current.owner === ownerKey) {
          pendingScene.current = {
            scope,
            canvasID,
            expires: Date.now() + 60_000,
          };
        }
      },
      consumeSceneHandoff: (scope, canvasID) => {
        const scene = pendingScene.current;
        if (memory.current.owner !== ownerKey || !scene) return false;
        if (scene.expires <= Date.now()) {
          pendingScene.current = null;
          return false;
        }
        if (scene.scope !== scope || scene.canvasID !== canvasID) return false;
        pendingScene.current = null;
        return true;
      },
      changed: () => setRevision((n) => n + 1),
      rememberEditor: (key, editor) => {
        if (memory.current.owner === ownerKey)
          memory.current.editors.set(key, editor);
      },
      readEditor: (key) =>
        memory.current.owner === ownerKey
          ? memory.current.editors.get(key)
          : undefined,
      readDraft: (key) => {
        const draft = memory.current.drafts.get(key);
        if (!draft) return;
        if (memory.current.owner === ownerKey) return structuredClone(draft);
        if (memory.current.owner.startsWith("guest/")) return guestText(draft);
      },
      saveDraft: (key, draft) => {
        if (memory.current.owner === ownerKey)
          memory.current.drafts.set(key, structuredClone(draft));
      },
      readSettings: (key) =>
        memory.current.owner === ownerKey
          ? memory.current.settings.get(key)
          : undefined,
      saveSettings: (key, settings) => {
        if (memory.current.owner === ownerKey)
          memory.current.settings.set(key, structuredClone(settings));
      },
    }),
    [ownerKey, revision],
  );
  return <Context value={value}>{children}</Context>;
}
export function useConversationContext() {
  return useContext(Context);
}
