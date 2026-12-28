"use client";
import {
  createContext,
  useCallback,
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
export type OutgoingMessage = { text: string; sentAt: number };
type AcceptedTurn = {
  projectID: string;
  sessionID: string;
  runID: string;
  message: OutgoingMessage;
};
interface ConversationContextValue {
  ownerKey: string;
  listRevision: number;
  rememberTurn: (turn: AcceptedTurn) => void;
  readTurn: (projectID: string, sessionID: string) => AcceptedTurn | undefined;
  forgetTurn: (turn: AcceptedTurn) => void;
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
function notifyHistoryChange(channel: BroadcastChannel | null) {
  try {
    channel?.postMessage("refresh");
  } catch {
    // A notification failure cannot invalidate an accepted turn.
  }
}

/** Page-lifetime memory only. No browser database or private cross-owner cache. */
export function ConversationProvider({ children }: { children: ReactNode }) {
  const session = useOptionalSession(),
    space = useSpace();
  const ownerKey = `${session?.actor.id ?? "guest"}/${space.selected?.id ?? "none"}`;
  const [revision, setRevision] = useState(0);
  // Other tabs only receive an invalidation. Each sidebar reads its own
  // authorized page and never trusts messages as a source of conversation data.
  const notices = useRef<BroadcastChannel | null>(null);
  const historyChannel =
    session?.actor.id && space.selected?.id && !space.pending
      ? `glowloom-history/${ownerKey}`
      : null;
  useEffect(() => {
    if (!historyChannel || typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(historyChannel);
    } catch {
      // Window focus also refreshes the sidebar in restricted contexts.
      return;
    }
    notices.current = channel;
    channel.onmessage = ({ data }) => {
      if (data === "refresh") setRevision((v) => v + 1);
    };
    return () => {
      notices.current = null;
      channel.onmessage = null;
      channel.close();
    };
  }, [historyChannel, session?.session_id]);
  // Bridge the route change after a first send. Keep only the creator's
  // input, never an assistant answer, permission, or server-side snapshot.
  const handoff = useRef<{
    turn: AcceptedTurn;
    expires: number;
    timer: number;
  } | null>(null);
  const forgetTurn = useCallback((turn?: AcceptedTurn) => {
    const pending = handoff.current;
    if (!pending || (turn && pending.turn !== turn)) return;
    window.clearTimeout(pending.timer);
    handoff.current = null;
  }, []);
  useEffect(
    () => () => forgetTurn(),
    [ownerKey, session?.session_id, forgetTurn],
  );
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
      rememberTurn: (turn) => {
        if (memory.current.owner !== ownerKey) return;
        forgetTurn();
        handoff.current = {
          turn,
          expires: Date.now() + 30_000,
          timer: window.setTimeout(() => forgetTurn(turn), 30_000),
        };
      },
      readTurn: (projectID, sessionID) => {
        const pending = handoff.current;
        if (
          memory.current.owner !== ownerKey ||
          !pending ||
          pending.expires <= Date.now()
        )
          return;
        const { turn } = pending;
        if (turn.projectID === projectID && turn.sessionID === sessionID)
          return turn;
      },
      forgetTurn,
      rememberSceneHandoff: (scope, canvasID) => {
        if (memory.current.owner === ownerKey) {
          // The sending page is leaving. Only the other tabs need to reload.
          notifyHistoryChange(notices.current);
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
      changed: () => {
        if (memory.current.owner !== ownerKey) return;
        setRevision((n) => n + 1);
        notifyHistoryChange(notices.current);
      },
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
    [ownerKey, revision, forgetTurn],
  );
  return <Context value={value}>{children}</Context>;
}
export function useConversationContext() {
  return useContext(Context);
}
