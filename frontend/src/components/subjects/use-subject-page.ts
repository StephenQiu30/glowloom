"use client";

import { useEffect, useState } from "react";
import { listSubjects } from "@/api/subjects";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import type { RequestContext } from "@/lib/request";
import {
  requireUnifiedSubjectPage,
  type UnifiedSubjectPage,
} from "./unified-contracts";

type SubjectPageQuery = {
  actorID?: string;
  scopeID?: string;
  query: string;
  type?: API.listSubjectsParams["type"];
  favorite?: boolean;
  page?: number;
  pageSize?: number;
  revision?: number;
  debounceMs?: number;
  enabled?: boolean;
};

/** Owns one numbered page; cursor consumers keep their continuation contract. */
export function useSubjectPage(
  context: RequestContext,
  {
    actorID,
    scopeID,
    query,
    type,
    favorite,
    page = 1,
    pageSize = DEFAULT_PAGE_SIZE,
    revision = 0,
    debounceMs = 0,
    enabled = true,
  }: SubjectPageQuery,
) {
  const ready =
    enabled && !!actorID && !!scopeID && context.scopeID === scopeID;
  const key = JSON.stringify([
    context.key,
    actorID,
    scopeID,
    query,
    type,
    favorite,
    page,
    pageSize,
    revision,
  ]);
  const [result, setResult] = useState<
    | { key: string; page: UnifiedSubjectPage }
    | { key: string; failure: { cause: unknown } }
    | null
  >(null);
  const current = ready && result?.key === key ? result : null;

  useEffect(() => {
    if (!ready || !actorID || !scopeID || !context.isCurrent()) return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    const load = async () => {
      if (!isCurrent()) return;
      try {
        const value = await listSubjects(
          {
            q: query || undefined,
            type,
            favorite: favorite || undefined,
            page,
            page_size: pageSize,
            order: "updated_desc",
          },
          { signal },
        );
        if (!isCurrent()) return;
        setResult({
          key,
          page: requireUnifiedSubjectPage(value, actorID, scopeID),
        });
      } catch (cause) {
        if (isCurrent()) setResult({ key, failure: { cause } });
      }
    };
    const timer =
      debounceMs > 0 ? setTimeout(() => void load(), debounceMs) : undefined;
    if (timer === undefined) void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    ready,
    context,
    actorID,
    scopeID,
    query,
    type,
    favorite,
    page,
    pageSize,
    key,
    debounceMs,
  ]);

  return {
    page: current && "page" in current ? current.page : undefined,
    failure: current && "failure" in current ? current.failure : undefined,
    loading: ready && current === null,
  };
}
