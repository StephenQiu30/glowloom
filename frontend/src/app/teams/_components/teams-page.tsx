"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  TeamWorkspaceDialog,
  type TeamDialogView,
} from "@/components/teams/team-workspace-dialog";

export function TeamsPage({ teamID }: { teamID?: string }) {
  const router = useRouter();
  const [view, setView] = useState<TeamDialogView>(
    teamID ? { teamID } : "list",
  );
  useEffect(() => {
    function readAnchor() {
      if (!teamID && window.location.hash === "#team-create") setView("create");
    }
    readAnchor();
    window.addEventListener("hashchange", readAnchor);
    return () => window.removeEventListener("hashchange", readAnchor);
  }, [teamID]);
  return (
    <TeamWorkspaceDialog
      view={view}
      cancelToList
      onViewChange={(next) => {
        setView(next);
        const url =
          next === "create"
            ? "/teams#team-create"
            : next === "list"
              ? "/teams"
              : `/teams/${encodeURIComponent(next.teamID)}`;
        window.history.replaceState(window.history.state, "", url);
      }}
      onClose={() => router.replace("/")}
    />
  );
}
