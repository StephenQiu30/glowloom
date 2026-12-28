"use client";
import { canvasConversationHref } from "@/components/canvas/assistant/canvas-conversation";
import { FeedbackToast } from "@/components/feedback/feedback-toast";

import { useRef, useState } from "react";
import { Check, Ellipsis, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { updateAgentSession } from "@/api/agent";
import { readErrorMessage } from "@/lib/read-error";
import { RequestError } from "@/lib/request";
import { SidebarMenuAction, SidebarMenuItem } from "@/components/ui/sidebar";
import { SidebarNavLink } from "@/components/layout/sidebar-nav-link";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";

import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function ConversationHistoryItem({
  item,
  scopeID,
  active,
  writable,
  onNavigate,
  onChange,
}: {
  item: API.AgentHistoryItem;
  scopeID: string;
  active: boolean;
  writable: boolean;
  onNavigate: () => void;
  onChange: (
    action: API.UpdateSessionRequest["action"],
    updated: API.SessionView,
  ) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const menu = useRef<HTMLButtonElement>(null);
  const mutation = useRef(false);
  const restoreFocus = useRef(false);
  async function update(
    action: API.UpdateSessionRequest["action"],
    title?: string,
  ) {
    if (mutation.current) return;
    mutation.current = true;
    setPending(true);
    setError("");
    try {
      const updated = await updateAgentSession(
        { pid: item.project_id, sid: item.id },
        { action, ...(title === undefined ? {} : { title }) },
      );
      setRename(null);
      setDeleting(false);
      onChange(action, updated);
    } catch (e) {
      setError(
        e instanceof RequestError && e.code === "session_has_active_run"
          ? "对话仍有进行中或待核对的任务，请处理后再删除。"
          : readErrorMessage(e),
      );
    } finally {
      mutation.current = false;
      setPending(false);
    }
  }
  function closeDelete() {
    if (mutation.current) return;
    setDeleting(false);
    setError("");
  }
  function edit(input: HTMLInputElement | null) {
    if (!input || input === document.activeElement) return;
    input.focus();
    input.select();
  }
  const href = item.canvas_id
    ? canvasConversationHref(item.canvas_id, item.id, scopeID)
    : item.independent_media
      ? `/conversations/${item.id}`
      : `/conversations/${item.id}?projectId=${item.project_id}`;
  const title = rename?.trim();
  return (
    <>
      {rename !== null ? (
        <SidebarMenuItem>
          <form
            className="flex min-h-8 items-center gap-1 ps-2 pe-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!title || Array.from(title).length > 240) {
                setError("请输入 1–240 个字符的对话名称。");
                return;
              }
              if (title === item.title) setRename(null);
              else void update("rename", title);
            }}
          >
            <Input
              ref={edit}
              aria-label="请输入名称"
              className="h-7 min-w-0 text-sm"
              value={rename}
              readOnly={pending}
              onChange={(event) => setRename(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !pending) {
                  event.stopPropagation();
                  setRename(null);
                  setError("");
                  requestAnimationFrame(() => menu.current?.focus());
                }
              }}
            />
            <Button
              type="submit"
              size="icon-sm"
              variant="ghost"
              aria-label="保存名称"
              disabled={pending}
            >
              <Check />
            </Button>
          </form>
        </SidebarMenuItem>
      ) : (
        <SidebarNavLink
          href={href}
          label={item.title}
          icon={item.pinned ? Pin : undefined}
          active={active}
          variant="history"
          size="history"
          onNavigate={onNavigate}
          actions={
            writable ? (
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuAction
                    ref={menu}
                    aria-label={`更多：${item.title}`}
                    showOnHover
                    disabled={pending}
                  >
                    <Ellipsis />
                  </SidebarMenuAction>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="right"
                  align="start"
                  onCloseAutoFocus={(event) => {
                    if (restoreFocus.current) {
                      event.preventDefault();
                      restoreFocus.current = false;
                    }
                  }}
                >
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      onSelect={() => {
                        setMenuOpen(false);
                        void update(item.pinned ? "unpin" : "pin");
                      }}
                    >
                      {item.pinned ? <PinOff /> : <Pin />}
                      {item.pinned ? "取消置顶" : "置顶"}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        setMenuOpen(false);
                        restoreFocus.current = true;
                        setError("");
                        setRename(item.title);
                      }}
                    >
                      <Pencil />
                      重命名
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        setMenuOpen(false);
                        restoreFocus.current = true;
                        setError("");
                        setDeleting(true);
                      }}
                    >
                      <Trash2 />
                      删除
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : undefined
          }
        />
      )}
      {error && !deleting && <FeedbackToast message={error} />}
      <AlertDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open) closeDelete();
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            menu.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>删除对话</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除「{item.title}」？
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <FeedbackToast message={error} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending} onClick={closeDelete}>
              取消
            </AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() => void update("delete")}
            >
              {pending ? "正在删除…" : "删除"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
