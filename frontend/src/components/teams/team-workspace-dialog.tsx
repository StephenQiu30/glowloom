"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import dynamic from "next/dynamic";
import { X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CreateTeamForm } from "./create-team-form";
import { TeamDirectory } from "./team-directory";
import styles from "./team-controls.module.css";
import { cn } from "cn";

const TeamDetails = dynamic(
  () => import("./team-details").then((m) => m.TeamDetails),
  {
    loading: () => <DialogTitle>正在读取团队</DialogTitle>,
  },
);
export type TeamDialogView = "list" | "create" | { teamID: string };

export function TeamWorkspaceDialog({
  view,
  onClose,
  returnFocusRef,
  onViewChange,
  onCreated,
  refreshBeforeCreated,
}: {
  onClose: () => void;
  refreshBeforeCreated?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
} & (
  | {
      view: TeamDialogView;
      onViewChange: (view: TeamDialogView) => void;
      onCreated?: never;
    }
  | {
      view: "create";
      onViewChange?: never;
      onCreated: (id: string) => void | Promise<void>;
    }
)) {
  const createTrigger = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [fromDirectory, setFromDirectory] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const back = () => onViewChange?.("list");
  function close() {
    if (pending) return;
    if (view === "create" && fromDirectory) back();
    else onClose();
  }
  useEffect(() => {
    if (view === "list" && fromDirectory) createTrigger.current?.focus();
    else if (view !== "create") content.current?.focus();
    content.current?.scrollTo?.(0, 0);
  }, [view, fromDirectory]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        ref={content}
        aria-describedby={undefined}
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const input =
            content.current?.querySelector<HTMLInputElement>("input:enabled");
          if (view === "create" && input) input.focus();
          else content.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (returnFocusRef?.current?.isConnected) {
            event.preventDefault();
            returnFocusRef.current.focus();
          }
        }}
        className={cn(
          styles.controls,
          "max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto overscroll-contain sm:p-6",
          view === "create"
            ? "sm:max-w-[30rem]"
            : view === "list"
              ? "sm:max-w-lg"
              : "sm:max-w-3xl",
        )}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="关闭"
          className="absolute top-2 right-2 max-md:size-11"
          disabled={pending}
          onClick={close}
        >
          <X aria-hidden />
        </Button>
        {view === "create" ? (
          <>
            <DialogHeader className="pr-10">
              <DialogTitle>创建团队</DialogTitle>
              <DialogDescription>
                创建后，你将成为团队管理员。
              </DialogDescription>
            </DialogHeader>
            <CreateTeamForm
              pending={pending}
              refreshBeforeCreated={refreshBeforeCreated}
              setPending={setPending}
              onCancel={close}
              onCreated={onCreated ?? ((teamID) => onViewChange?.({ teamID }))}
            />
          </>
        ) : view === "list" ? (
          <TeamDirectory
            createTrigger={createTrigger}
            onCreate={() => {
              setFromDirectory(true);
              onViewChange?.("create");
            }}
            onSelect={(teamID) => onViewChange?.({ teamID })}
          />
        ) : (
          <TeamDetails key={view.teamID} id={view.teamID} onBack={back} />
        )}
      </DialogContent>
    </Dialog>
  );
}
