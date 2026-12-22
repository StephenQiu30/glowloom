"use client";

import { useCommands } from "@glowloom/canvas/react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { notifyError } from "@/components/canvas/runtime/components/feedback/error-notification";

// An extension contributes to the existing host menus. Radix portals retain
// the editor context, even if another canvas is mounted on the same page.
export function CanvasPluginActions({
  surface,
}: {
  surface: "menu" | "settings" | "context";
}) {
  const commands = useCommands(
    surface === "context" ? "canvas.contextMenu" : "canvas.toolbar",
  );
  return commands.map(({ id, title, enabled, run }) => {
    const execute = async () => {
      try {
        await run();
      } catch (error) {
        notifyError(error, "画布操作未完成");
      }
    };
    return surface === "settings" ? (
      <Button
        key={id}
        type="button"
        variant="ghost"
        size="sm"
        disabled={!enabled}
        onClick={execute}
      >
        {title}
      </Button>
    ) : (
      <DropdownMenuItem key={id} disabled={!enabled} onSelect={execute}>
        {title}
      </DropdownMenuItem>
    );
  });
}
