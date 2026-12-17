"use client";

import {
  Fragment,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSpace } from "@/components/spaces/space-context";
import { ContentState } from "@/components/layout/content-state";
import { CanvasLoading } from "@/components/layout/loading-state";
import { Button } from "@/components/ui/button";
import { isProjectID } from "@/components/projects/project";
import { locateCanvas } from "@/api/canvases";
import {
  getRequestContext,
  RequestError,
  subscribeContextChange,
} from "@/lib/request";

type CanvasLocation = {
  canvas_id: string;
  project_id: string;
  scope_id: string;
};
type Destination =
  | { kind: "loading" }
  | { kind: "ready"; location: CanvasLocation }
  | { kind: "error"; unavailable: boolean };

export function CanvasLocationGate({
  canvasID,
  children,
}: {
  canvasID: string;
  children: (location: CanvasLocation) => ReactNode;
}) {
  const space = useSpace();
  const context = useSyncExternalStore(
    subscribeContextChange,
    getRequestContext,
    () => null,
  );
  const router = useRouter();
  const search = useSearchParams();
  const [destination, setDestination] = useState<Destination>({
    kind: "loading",
  });
  const [attempt, setAttempt] = useState(0);
  const selectionAttempt = useRef<{
    scopeID: string;
    spaceList: API.SpaceView[];
  } | null>(null);
  const locating = destination.kind === "loading";

  useEffect(() => {
    if (!locating || !context?.scopeID || !context.isCurrent()) return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    void locateCanvas({ id: canvasID }, { signal }).then(
      (location) => {
        if (!isCurrent()) return;
        if (
          !location ||
          location.canvas_id !== canvasID ||
          !isProjectID(location.project_id) ||
          !isProjectID(location.scope_id)
        ) {
          setDestination({ kind: "error", unavailable: false });
          return;
        }
        setDestination({
          kind: "ready",
          location: {
            canvas_id: canvasID,
            project_id: location.project_id,
            scope_id: location.scope_id,
          },
        });
      },
      (error: unknown) => {
        if (isCurrent())
          setDestination({
            kind: "error",
            unavailable:
              error instanceof RequestError &&
              [403, 404].includes(error.status),
          });
      },
    );
    return () => controller.abort();
  }, [canvasID, attempt, context, locating]);

  const target = destination.kind === "ready" ? destination.location : null;
  const scopeReady =
    !!target &&
    !space.pending &&
    space.selected?.id === target.scope_id &&
    context?.scopeID === target.scope_id;
  const unavailableSpace =
    target &&
    !space.pending &&
    !space.spaces.some((item) => item.id === target.scope_id);
  const selectSpace = useEffectEvent((id: string) => space.select(id));
  useEffect(() => {
    if (space.pending) {
      selectionAttempt.current = null;
      return;
    }
    if (
      !target ||
      !context?.scopeID ||
      !context.isCurrent() ||
      unavailableSpace ||
      space.error ||
      space.selected?.id === target.scope_id ||
      (selectionAttempt.current?.scopeID === target.scope_id &&
        selectionAttempt.current.spaceList === space.spaces)
    )
      return;
    const selection = { scopeID: target.scope_id, spaceList: space.spaces };
    selectionAttempt.current = selection;
    let active = true;
    void selectSpace(selection.scopeID).catch(() => {
      if (active && context.isCurrent())
        setDestination({ kind: "error", unavailable: false });
    });
    return () => {
      active = false;
    };
  }, [
    target,
    context,
    space.selected?.id,
    space.spaces,
    space.pending,
    space.error,
    unavailableSpace,
  ]);

  useEffect(() => {
    if (!target || !scopeReady || !context?.isCurrent()) return;
    if (
      search.get("scope_id") === target.scope_id &&
      search.get("project_id") === target.project_id
    )
      return;
    const params = new URLSearchParams(search.toString());
    params.set("scope_id", target.scope_id);
    params.set("project_id", target.project_id);
    router.replace(`/canvas?${params}`, { scroll: false });
  }, [target, scopeReady, context, router, search]);

  const inaccessible =
    (destination.kind === "error" && destination.unavailable) ||
    unavailableSpace;
  const selectionFailed =
    target &&
    !space.pending &&
    space.selected?.id !== target.scope_id &&
    space.error;
  if (destination.kind === "error" || selectionFailed || unavailableSpace)
    return (
      <ContentState
        className="h-dvh"
        state="error"
        title="无法打开画布"
        description={
          inaccessible ? "链接已失效或暂无访问权限。" : "暂时无法连接，请重试。"
        }
        actions={
          inaccessible ? (
            <Button asChild>
              <Link href="/assets?view=canvas">返回画布列表</Link>
            </Button>
          ) : (
            <Button
              onClick={() => {
                selectionAttempt.current = null;
                setDestination({ kind: "loading" });
                setAttempt((value) => value + 1);
                if (space.error) void space.refresh();
              }}
            >
              重试
            </Button>
          )
        }
      />
    );
  if (!context || !target || !scopeReady) return <CanvasLoading />;
  return <Fragment key={context.key}>{children(target)}</Fragment>;
}
