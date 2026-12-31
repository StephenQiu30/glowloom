"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { readErrorMessage } from "@/lib/read-error";
import {
  canvasConversationPages,
  type CanvasConversationScope,
} from "./canvas-conversation";

export function CanvasConversationMenu({
  title,
  sessionID,
  locked,
  onChoose,
  actorID,
  scopeID,
  projectID,
  canvasID,
}: CanvasConversationScope & {
  title: string;
  sessionID?: string | null;
  locked: boolean;
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<API.SessionView[]>([]);
  const [status, setStatus] = useState("正在读取会话…");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      let count = 0;
      try {
        for await (const page of canvasConversationPages(
          { actorID, projectID, scopeID, canvasID },
          controller.signal,
        )) {
          if (controller.signal.aborted) return;
          count += page.length;
          if (page.length) setItems((previous) => [...previous, ...page]);
        }
        if (!controller.signal.aborted) setStatus(count ? "" : "暂无历史会话");
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatus(readErrorMessage(error));
          setFailed(true);
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [open, actorID, projectID, scopeID, canvasID, attempt]);
  function resetList() {
    setItems([]);
    setStatus("正在读取会话…");
    setFailed(false);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) resetList();
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 shrink gap-1 px-2 text-sm font-normal"
          title={title}
          aria-label="会话列表"
          disabled={locked}
        >
          <Typeset as="span" className="truncate">
            {title}
          </Typeset>
          <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="画布会话列表"
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        className="z-[65] max-h-[min(24rem,65dvh)] gap-1 overflow-y-auto p-1"
      >
        {items.map((item) => (
          <Button
            key={item.id}
            variant="ghost"
            size="sm"
            className="w-full min-w-0 justify-between text-left font-normal"
            title={item.title || "未命名会话"}
            aria-current={item.id === sessionID || undefined}
            onClick={() => {
              setOpen(false);
              onChoose(item.id);
            }}
          >
            <Typeset as="span" className="truncate">
              {item.title || "未命名会话"}
            </Typeset>
            {item.id === sessionID && <Check aria-hidden="true" />}
          </Button>
        ))}
        {status && (
          <Typeset variant="caption" role="status" className="px-2 py-1">
            {status}
          </Typeset>
        )}
        {failed && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              resetList();
              setAttempt((value) => value + 1);
            }}
          >
            重新读取
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
