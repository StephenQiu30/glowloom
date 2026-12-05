"use client";

import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { useSpace } from "@/components/spaces/space-context";
import { IconAction } from "@/components/ui/icon-action";
import { TeamWorkspaceDialog } from "./team-workspace-dialog";

export function CreateTeamAction({
  onCreated,
  variant = "outline",
}: {
  onCreated: (id: string) => void;
  variant?: "default" | "outline";
}) {
  const { teamCreationEnabled } = useSpace();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <>
      {teamCreationEnabled !== false && (
        <IconAction
          ref={trigger}
          icon={Plus}
          label="创建团队"
          variant={variant}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        />
      )}
      {open && (
        <TeamWorkspaceDialog
          view="create"
          onClose={() => setOpen(false)}
          returnFocusRef={trigger}
          onCreated={(id) => {
            setOpen(false);
            onCreated(id);
          }}
        />
      )}
    </>
  );
}
