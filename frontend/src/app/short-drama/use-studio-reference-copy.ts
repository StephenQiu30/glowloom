"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  createPersonalReferenceCopy,
  executePersonalReferenceCopy,
  type PersonalReferenceCopy,
} from "@/components/media/copy-personal-references";
import {
  studioReferenceItems,
  validateStudioInputReferences,
  type StudioInput,
} from "./studio-input";
import { freezeStudioCopy } from "./studio-handoff";
import { isProjectID } from "@/components/projects/project";
import { usePersonalReferenceScope } from "@/components/media/reference-scope";
import { useSpace } from "@/components/spaces/space-context";
import { mediaError } from "@/components/media/library";

export function useStudioReferenceCopy(
  input: StudioInput | undefined,
  projectID: string,
  owner: string,
  enabled: boolean,
  onCopied: (assets: API.AssetSummary[]) => void,
) {
  const copied = useEffectEvent(onCopied);
  const source = usePersonalReferenceScope();
  const target = useSpace().selected?.id;
  const [snapshot] = useState(() => {
    const error = validateStudioInputReferences(input);
    return { error, items: error ? [] : studioReferenceItems(input) };
  });
  const { items } = snapshot;
  const [assets, setAssets] = useState<API.AssetSummary[] | null>(
    items.length || snapshot.error ? null : [],
  );
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const command = useRef<PersonalReferenceCopy | null>(null);
  useEffect(() => {
    if (!items.length || !enabled || assets) return;
    const c = new AbortController();
    void (async () => {
      try {
        command.current ??= await freezeStudioCopy(
          owner,
          projectID,
          await createPersonalReferenceCopy(
            projectID,
            items,
            owner.split("/")[0]!,
            c.signal,
            source,
            target,
          ),
        );
        // A reload resumes the original transfer. A lost first response may
        // conflict on revision, but must never start a second copy.
        const url = new URL(window.location.href);
        const brief = url.searchParams.get("brief");
        const transfer = url.searchParams.get("transfer");
        if (isProjectID(brief)) {
          command.current = { ...command.current, key: brief };
          if (isProjectID(transfer) && !command.current.job)
            command.current.job = { id: transfer, revision: 0 };
        }
        const result = await executePersonalReferenceCopy(
          command.current,
          c.signal,
          (id) => {
            const current = new URL(window.location.href);
            if (
              !brief ||
              current.searchParams.get("brief") !== brief ||
              current.searchParams.get("transfer") === id ||
              c.signal.aborted
            )
              return;
            current.searchParams.set("transfer", id);
            window.history.replaceState(null, "", current);
          },
        );
        if (!c.signal.aborted) {
          copied(result);
          setAssets(result);
          setError("");
        }
      } catch (e) {
        if (!c.signal.aborted)
          setError(
            e instanceof Error && !("status" in e) ? e.message : mediaError(e),
          );
      }
    })();
    return () => c.abort();
  }, [enabled, projectID, owner, items, attempt, assets, source, target]);
  return {
    assets,
    error: snapshot.error || error,
    pending: !assets && !snapshot.error && !error,
    retry: () => {
      setError("");
      setAttempt((n) => n + 1);
    },
  };
}
