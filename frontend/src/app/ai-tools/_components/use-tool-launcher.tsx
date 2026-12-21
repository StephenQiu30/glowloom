"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { useOptionalSession } from "@/components/auth/session";
import { toast } from "@/components/feedback/notification";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { AssetCreateProject } from "@/components/projects/asset-create-project";
import { useSpace } from "@/components/spaces/space-context";
import type { Tool } from "./catalog";

const ToolImportDialog = dynamic(() =>
  import("./tool-import-dialog").then((module) => module.ToolImportDialog),
);

export function useToolLauncher() {
  const session = useOptionalSession();
  const login = useLoginDialog();
  const { selected, pending } = useSpace();
  const readOnly = !!session && selected?.writable === false;
  const [opened, setOpened] = useState<Tool | null>(null);
  const [locked, setLocked] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const focusOpener = () => opener.current?.focus();

  function launch(tool: Tool, trigger: HTMLButtonElement) {
    if (readOnly) return;
    if ("template" in tool) {
      if (!session) {
        login();
        return;
      }
      if (pending || !selected?.writable) {
        toast.error("请选择可写的创作空间", { id: "tool-workspace" });
        return;
      }
    }
    opener.current = trigger;
    setOpened(tool);
  }

  const dialog = !readOnly && (
    <>
      {opened && "media" in opened && (
        <ToolImportDialog
          key={`${opened.id}/${session?.actor.id ?? "guest"}/${selected?.id ?? "none"}`}
          tool={opened}
          onClose={() => setOpened(null)}
          onCloseAutoFocus={focusOpener}
        />
      )}
      {opened && "template" in opened && (
        <AssetCreateProject
          kind="canvas"
          template={{ key: opened.template, name: opened.name }}
          onClose={() => setOpened(null)}
          onLock={setLocked}
        />
      )}
    </>
  );
  return { launch, locked: locked || readOnly, dialog };
}
