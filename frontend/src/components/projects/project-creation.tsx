"use client";

import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  createIndependentCanvas,
  getProject,
  getProjectCreation,
} from "@/api/projects";
import { getCanvas } from "@/api/canvases";
import { AuthDialog } from "@/components/auth/auth-dialog";
import {
  useOptionalSession,
  useSessionUpdate,
  ensureSessionFresh,
} from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "@/components/feedback/notification";

import {
  getSessionGeneration,
  getScopeGeneration,
  getCreationScope,
  RequestError,
} from "@/lib/request";
import { projectIntentStore } from "./project-intent-store";
import { ProjectCreationController } from "./project-creation-controller";
import { requireProject } from "./project";
import type {
  ProjectCreationState,
  IntentTarget,
} from "./project-creation-state";

type CreationActions = {
  start: (description?: string) => Promise<void>;
  state: ProjectCreationState;
  checkResult: () => Promise<void>;
  continueOriginal: () => Promise<void>;
  reopen: () => Promise<void>;
  disabled: boolean;
};
const CreationContext = createContext<CreationActions>({
  start: async () => {},
  checkResult: async () => {},
  continueOriginal: async () => {},
  reopen: async () => {},
  state: { phase: "idle" },
  disabled: false,
});
export const useProjectCreation = () => useContext(CreationContext);
let guestCreateIntent: { description?: string; location: string } | null = null;

export function ProjectCreationProvider({ children }: { children: ReactNode }) {
  const session = useOptionalSession(),
    setSession = useSessionUpdate(),
    space = useSpace(),
    router = useRouter();
  const [auth, setAuth] = useState(false);
  const actionLocation = useRef<string | null>(null);
  const actorId = session?.actor.id,
    scopeId = space.selected?.id,
    writable = space.selected?.writable,
    pending = space.pending;
  const scopeKey = space.spaces.map((s) => s.id).join(",");
  const controller = useMemo(
    () =>
      new ProjectCreationController({
        intents: projectIntentStore,
        context: async () => {
          const fenceEpoch = await projectIntentStore.checkpoint();
          const scopeGeneration = getScopeGeneration();
          const current = await ensureSessionFresh();
          if (
            !actorId ||
            current.actor.id !== actorId ||
            !scopeId ||
            pending ||
            getCreationScope() !== scopeId ||
            getScopeGeneration() !== scopeGeneration
          )
            throw new Error("creation_context_changed");
          const context = {
            actorId,
            scopeId,
            sessionGeneration: getSessionGeneration(),
            scopeGeneration,
            fenceEpoch,
          };
          await projectIntentStore.activate(context);
          return context;
        },
        isCurrent: (context) =>
          context.actorId === actorId &&
          context.scopeId === scopeId &&
          getCreationScope() === scopeId &&
          context.sessionGeneration === getSessionGeneration() &&
          context.scopeGeneration === getScopeGeneration(),
        allowedScopes: () => (scopeKey ? scopeKey.split(",") : []),
        resolve: (key) => getProjectCreation({ key }),
        create: (body, key) => {
          if (!writable) throw new RequestError("forbidden", 403);
          return createIndependentCanvas(body, {
            headers: { "Idempotency-Key": key },
            sessionRecovery: "never",
          });
        },
        readTarget: async (target: IntentTarget) => {
          const [p, c] = await Promise.all([
            getProject({ pid: target.projectId }),
            getCanvas({ id: target.canvasId }),
          ]);
          const project = requireProject(p, true);
          if (
            project.id !== target.projectId ||
            project.canvas_id !== target.canvasId ||
            project.is_delete !== false ||
            !["active", "archived"].includes(project.status ?? "") ||
            c.id !== target.canvasId ||
            c.project_id !== target.projectId ||
            !Array.isArray(c.nodes) ||
            !Array.isArray(c.edges)
          )
            throw new RequestError("invalid_receipt");
        },
        canNavigate: () => actionLocation.current === window.location.href,
        navigate: (target) =>
          router.push(
            `/canvas?project_id=${target.projectId}&canvas_id=${target.canvasId}`,
          ),
      }),
    [actorId, scopeId, writable, pending, scopeKey, router],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot,
  );
  const continueAfterLogin = useEffectEvent((description?: string) => {
    void start(description);
  });
  useEffect(() => {
    if (!actorId || !scopeId || pending) return;
    let active = true;
    controller.resume();
    queueMicrotask(() => {
      if (active) {
        if (guestCreateIntent) {
          const { description, location } = guestCreateIntent;
          guestCreateIntent = null;
          if (location !== window.location.href) return;
          continueAfterLogin(description);
        } else void controller.restore(actorId);
      }
    });
    return () => {
      active = false;
      controller.dispose();
      actionLocation.current = null;
    };
  }, [actorId, scopeId, pending, controller]);
  async function start(description?: string) {
    actionLocation.current = window.location.href;
    if (!session) {
      guestCreateIntent = { description, location: window.location.href };
      setAuth(true);
      return;
    }
    const originalPage = window.location.href;
    await controller.start(description);
    const { phase } = controller.snapshot();
    const { pathname, searchParams } = new URL(originalPage);
    const hasInlineStatus =
      pathname === "/projects" ||
      (pathname === "/assets" && searchParams.get("view") === "canvas");
    if (
      !hasInlineStatus &&
      originalPage === window.location.href &&
      actionLocation.current === originalPage &&
      phase !== "ready" &&
      phase !== "idle" &&
      !isSubmitting(phase)
    ) {
      toast.info("请在画布列表查看创建结果", {
        id: "canvas-creation-status",
        action: {
          label: "查看画布",
          onClick: () => {
            toast.dismiss("canvas-creation-status");
            router.push("/assets?view=canvas");
          },
        },
      });
    }
  }

  return (
    <CreationContext.Provider
      value={{
        start,
        state,
        disabled:
          (!!session && (!scopeId || pending || !writable)) ||
          isSubmitting(state.phase),
        checkResult: controller.resolve,
        continueOriginal: () => {
          actionLocation.current = window.location.href;
          return controller.continueOriginal();
        },
        reopen: () => {
          actionLocation.current = window.location.href;
          return controller.reopen();
        },
      }}
    >
      {children}
      <AuthDialog
        open={auth}
        onOpenChange={(open) => {
          setAuth(open);
          if (!open) guestCreateIntent = null;
        }}
        onAuthenticated={(next) => {
          setSession(next);
          setAuth(false);
        }}
      />
    </CreationContext.Provider>
  );
}

function isSubmitting(phase: ProjectCreationState["phase"]) {
  return (
    phase === "checking_context" ||
    phase === "preparing" ||
    phase === "preflight" ||
    phase === "checking_result" ||
    phase === "submitting" ||
    phase === "opening"
  );
}

export function ProjectCreationStatus() {
  const { state, checkResult, continueOriginal, reopen } = useProjectCreation();
  const space = useSpace();
  const { phase } = state;
  if (phase === "idle" || phase === "ready") return null;

  let title = "正在创建画布";
  let detail = "message" in state ? state.message : undefined;
  let action: ReactNode;
  if (
    phase === "preflight_failed" ||
    phase === "unknown" ||
    phase === "blocked" ||
    phase === "storage_failed"
  ) {
    title =
      phase === "preflight_failed"
        ? "暂时无法创建画布"
        : "暂时无法获取创建结果";
    action = (
      <Button size="sm" variant="outline" onClick={checkResult}>
        查看创建结果
      </Button>
    );
  } else if (phase === "unrecorded") {
    title = "暂未找到创建结果";
    detail = "继续时会沿用上次请求，避免创建重复画布。";
    action = (
      <Button
        size="sm"
        variant="outline"
        disabled={!space.selected?.writable}
        onClick={continueOriginal}
      >
        继续创建
      </Button>
    );
  } else if (phase === "scope_required" && "scopeIds" in state) {
    title = "另一个空间有待确认的画布";
    action = state.scopeIds.map((id) => {
      const candidate = space.spaces.find((item) => item.id === id);
      return candidate ? (
        <Button
          key={id}
          size="sm"
          variant="outline"
          onClick={() => void space.select(id)}
        >
          切换到{candidate.name}
        </Button>
      ) : null;
    });
  } else if ("target" in state && phase !== "opening") {
    title =
      phase === "created_storage_failed"
        ? "画布已创建，恢复信息保存失败"
        : phase === "ack_failed"
          ? "画布已创建，恢复信息待清理"
          : detail
            ? "画布已创建，暂时无法打开"
            : "已找回上次创建的画布";
    if (phase === "created_storage_failed") detail = "浏览器未能保存恢复信息。";
    if (phase === "ack_failed") detail = "浏览器未能清理恢复信息。";
    action = (
      <Button size="sm" variant="outline" onClick={reopen}>
        重新打开
      </Button>
    );
  } else if (phase === "rejected") {
    title = "画布创建失败";
  } else if (phase === "checking_result") {
    title = "正在查询创建结果";
  } else if (phase === "opening") {
    title = "正在打开画布";
  }

  return (
    <Alert
      role="status"
      className="my-3 flex flex-wrap items-center justify-between gap-2"
    >
      <div className="min-w-0">
        <AlertTitle role="heading" aria-level={2}>
          {title}
        </AlertTitle>
        {detail && <AlertDescription>{detail}</AlertDescription>}
      </div>
      {action && (
        <div className="flex flex-wrap gap-2 max-md:[&_button]:min-h-11">
          {action}
        </div>
      )}
    </Alert>
  );
}
