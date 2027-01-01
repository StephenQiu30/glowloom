"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR from "swr";
import { bookRequestKeys, isBookSession } from "./book-asset-runs";
import useSWRInfinite from "swr/infinite";
import {
  BookOpen,
  Check,
  ChevronDown,
  MessageSquarePlus,
  Pencil,
  Settings2,
} from "lucide-react";
import { listAgentSessions, updateAgentSession } from "@/api/agent";
import { useConversationContext } from "@/components/conversations/conversation-context";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Field, FieldLabel, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { readErrorMessage } from "@/lib/read-error";
import { DramaAgentSettings } from "./drama-agent-settings";

export function DramaAssistantToolbar({
  projectID,
  scopeID,
  actorID,
  sessionID,
  title,
  locked,
  writable,
  book,
  onSelect,
  onRename,
}: {
  projectID: string;
  scopeID: string;
  actorID: string;
  sessionID?: string;
  title: string;
  locked: boolean;
  writable: boolean;
  book?: { version: string; episodes: API.Episode[]; open: () => void };
  onSelect: (id?: string) => void;
  onRename: (title: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const memory = useConversationContext();
  const history = useSWRInfinite(
    (index, previous: { next_cursor?: string } | null) =>
      open && (!index || previous?.next_cursor)
        ? ([
            "drama-assistant-sessions",
            actorID,
            scopeID,
            projectID,
            memory?.listRevision,
            previous?.next_cursor,
          ] as const)
        : null,
    ([, , , pid, , cursor]) => listAgentSessions({ pid, cursor, limit: 50 }),
  );
  const ids = book?.episodes.flatMap((e) => (e.id ? [e.id] : []));
  const batch = useSWR(
    open && book && ids?.length
      ? ([
          "book-session-keys",
          actorID,
          scopeID,
          projectID,
          book.version,
          ids,
        ] as const)
      : null,
    ([, actor, scope, pid, version, episodeIDs]) =>
      bookRequestKeys({ owner: `${actor}/${scope}`, pid, version }, episodeIDs),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const sessions =
    history.data
      ?.flatMap((page) => page.items)
      .filter(
        (s) =>
          s.project_id === projectID &&
          s.scope_id === scopeID &&
          s.actor_id === actorID,
      ) ?? [];
  const grouped = new Set(
    sessions.filter(
      (s) => book && batch.data && isBookSession(s, batch.data, book.episodes),
    ),
  );
  function item(s: API.ProjectSession) {
    return (
      <DropdownMenuItem
        key={s.id}
        disabled={locked}
        onSelect={() => onSelect(s.id)}
      >
        <Typeset as="span" className="flex-1 truncate">
          {s.id === sessionID ? title : s.title}
        </Typeset>
        {sessionID === s.id && <Check aria-label="当前对话" />}
      </DropdownMenuItem>
    );
  }
  async function save() {
    const name = rename?.trim();
    if (
      !sessionID ||
      !name ||
      Array.from(name).length > 240 ||
      saving ||
      locked ||
      !writable
    )
      return;
    setSaving(true);
    setError("");
    try {
      const updated = await updateAgentSession(
        { pid: projectID, sid: sessionID },
        { action: "rename", title: name },
      );
      if (updated.id !== sessionID || updated.project_id !== projectID)
        throw new Error("对话更新回执无效");
      onRename(updated.title);
      memory?.changed();
      setRename(null);
    } catch (e) {
      setError(readErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="me-auto min-w-0 flex-1 shrink justify-start overflow-hidden"
            aria-label="对话记录"
            title={title || "短剧助手"}
          >
            <Typeset as="span" className="truncate">
              {title || "短剧助手"}
            </Typeset>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-(--radix-dropdown-menu-content-available-height) w-56 overflow-y-auto"
        >
          {history.error ? (
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                void history.mutate();
              }}
            >
              重新读取对话
            </DropdownMenuItem>
          ) : (
            !sessions.length && (
              <DropdownMenuItem disabled>
                {history.isLoading ? "正在读取对话…" : "暂无对话记录"}
              </DropdownMenuItem>
            )
          )}
          {book && grouped.size > 0 && (
            <>
              <DropdownMenuItem disabled={locked} onSelect={book.open}>
                <BookOpen />
                查看全剧拆解
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>分集会话</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) w-52 overflow-y-auto">
                  {Array.from(grouped, item)}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
            </>
          )}
          {sessions.filter((s) => !grouped.has(s)).map(item)}
          {history.data?.at(-1)?.next_cursor && (
            <DropdownMenuItem
              disabled={history.isValidating}
              onSelect={(e) => {
                e.preventDefault();
                void history.setSize((n) => n + 1);
              }}
            >
              更多记录
            </DropdownMenuItem>
          )}
          {sessionID && writable && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={locked}
                onSelect={() => {
                  setRename(title);
                  setError("");
                }}
              >
                <Pencil />
                重命名
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <IconAction
        label="新对话"
        icon={MessageSquarePlus}
        disabled={locked || !writable || !sessionID}
        onClick={() => onSelect()}
      />
      <DialogTrigger asChild>
        <IconAction label="Agent 设置" icon={Settings2} />
      </DialogTrigger>
      <DramaAgentSettings actorID={actorID} />
      <Dialog
        open={rename !== null}
        onOpenChange={(v) => {
          if (!v && !saving) setRename(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名对话</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field>
              <FieldLabel htmlFor="drama-thread-name">对话名称</FieldLabel>
              <Input
                id="drama-thread-name"
                value={rename ?? ""}
                onChange={(e) => setRename(e.target.value)}
                disabled={saving}
              />
              {error && <FieldError>{error}</FieldError>}
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setRename(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={
                  saving ||
                  !rename?.trim() ||
                  Array.from(rename.trim()).length > 240
                }
              >
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
