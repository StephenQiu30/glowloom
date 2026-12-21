"use client";

import { useEffect, useEffectEvent } from "react";

const listeners = new Set<(team: string) => void>();

// The socket contains a version only. Team views always reread their own
// authorized projection, including when a tab returns after being offline.
export function notifyTeamCreditsChanged(teamID: string) {
  for (const notify of listeners) notify(teamID);
}

export function useTeamCreditUpdates(
  teamID: string | undefined,
  reload: () => void,
) {
  const refresh = useEffectEvent(reload);
  useEffect(() => {
    if (!teamID) return;
    const notify = (id: string) => {
      if (teamID === id && !document.hidden) refresh();
    };
    const focus = () => notify(teamID);
    listeners.add(notify);
    window.addEventListener("focus", focus);
    return () => {
      listeners.delete(notify);
      window.removeEventListener("focus", focus);
    };
  }, [teamID]);
}
