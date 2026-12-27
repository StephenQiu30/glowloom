"use client";
import { isPlatformAdmin } from "./platform-role";
import { clearSpacePreference } from "@/components/spaces/space-preference";
import { branchJournal } from "@/components/generation/draft-save";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useState,
  useRef,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { getSession, deleteSession } from "@/api/identity";
import { useAccountPreferences } from "@/components/account/account-preferences";
import { AvatarStoreProvider } from "@/components/account/avatar-store";
import {
  RequestError,
  setCSRFToken,
  subscribeSessionInvalidation,
  getSessionGeneration,
  getScopeGeneration,
  isRequestCancellation,
  notifySessionInvalidation,
  setSessionRecovery,
  sessionCancellation,
} from "@/lib/request";
import {
  requireSession,
  canonicalAuthLink,
  isOlderSession,
  isTransientRequestError,
} from "./contracts";
import { loginLocation } from "./auth-return";
import {
  sessionIdentitySource,
  isCurrentSession,
  announceSessionIdentityChange,
  configureSessionRenewal,
  disposeSessionRenewal,
  ensureSessionFresh,
  hasReadableCSRFCookie,
} from "./session-renewal";
export { ensureSessionFresh, disposeSessionRenewal } from "./session-renewal";
import { Button } from "@/components/ui/button";
import {
  ApplicationLoading,
  ApplicationState,
} from "@/components/layout/application-state";
import { FeedbackAlert } from "@/components/feedback/feedback-alert";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { projectIntentStore } from "@/components/projects/project-intent-store";
import { projectPresentationStore } from "@/components/projects/project-presentation-store";

const SESSION_TRANSIENT_RETRY_MS = 750;
const FOREGROUND_RECHECK_MIN_INTERVAL_MS = 1_000;
const SESSION_STATUS_TOAST_ID = "glowloom-session-status";

let privateCleanup = Promise.resolve();
function queuePrivateCleanup(
  options?: Parameters<typeof branchJournal.clear>[0],
) {
  if (!options?.retainWriter) clearSpacePreference();
  projectPresentationStore.clear();
  const intentCleanup = projectIntentStore
    .invalidate(
      options?.preserveInput || options?.retainWriter
        ? "passive_expiry"
        : "active_logout",
    )
    .catch(() => {});
  privateCleanup = privateCleanup
    .then(async () => {
      await Promise.all([branchJournal.clear(options), intentCleanup]);
    })
    .catch(() => {});
  return privateCleanup;
}
export const SessionContext = createContext<API.EmailSessionView | null>(null);
const SessionUpdateContext = createContext<
  (session: API.EmailSessionView) => void
>(() => {});
export function useOptionalSession() {
  return useContext(SessionContext);
}
export function useSessionUpdate() {
  return useContext(SessionUpdateContext);
}
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("会话尚未就绪");
  return session;
}
const SessionStatusContext = createContext<{
  guest: boolean;
  resolving: boolean;
  publicUnavailable: boolean;
  error: string;
  canonicalLink: string | null;
  retry: () => void;
} | null>(null);
export function useOptionalSessionStatus() {
  return useContext(SessionStatusContext);
}

/** Root-owned identity; route checks never discard an already confirmed session. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { setTheme } = useTheme();
  const [session, setSession] = useState<API.EmailSessionView | null>(null);
  const [error, setError] = useState("");
  const [canonicalLink, setCanonicalLink] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [guest, setGuest] = useState(false);
  const updateVersion = useRef(0);
  const guestCleaned = useRef(false);
  const lastForegroundCheckAt = useRef(0);
  const [publicUnavailable, setPublicUnavailable] = useState(false);
  const hasConfirmedSession = useEffectEvent(() => session !== null);
  const staleSession = useEffectEvent((next: API.EmailSessionView) =>
    isOlderSession(next, session),
  );
  const prepareIdentity = useEffectEvent((next: API.EmailSessionView) => {
    if (
      session &&
      (session.actor.id !== next.actor.id ||
        session.session_id !== next.session_id)
    ) {
      disposeSessionRenewal();
      setCSRFToken(null);
      setSession(null);
      void queuePrivateCleanup();
      return true;
    }
    return false;
  });
  useEffect(() => {
    const controller = new AbortController();
    const version = ++updateVersion.current;
    const background = hasConfirmedSession();
    const identity = getSessionGeneration();
    const scope = getScopeGeneration();
    const readSession = () =>
      getSession({ signal: controller.signal, sessionRecovery: "never" });
    let cancelRetry: (() => void) | undefined;
    let journalCheckpoint: string | null | undefined;
    branchJournal
      .checkpoint()
      .then((value) => {
        journalCheckpoint = value;
      })
      .catch(() => {})
      .then(readSession)
      .catch(async (reason: unknown) => {
        if (
          !background ||
          controller.signal.aborted ||
          updateVersion.current !== version
        )
          throw reason;
        // Restoring the canvas space cancels an in-flight foreground GET.
        // Recheck once under the new scope, never across a change of account.
        if (
          isRequestCancellation(reason) &&
          getSessionGeneration() === identity &&
          getScopeGeneration() !== scope
        )
          return readSession();
        if (!isTransientRequestError(reason)) throw reason;
        // Retry a transient background check once before interrupting an active user.
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, SESSION_TRANSIENT_RETRY_MS);
          cancelRetry = () => {
            window.clearTimeout(timer);
            resolve();
          };
        });
        cancelRetry = undefined;
        if (controller.signal.aborted || updateVersion.current !== version)
          throw reason;
        return readSession();
      })
      .catch(async (reason: unknown) => {
        if (
          reason instanceof RequestError &&
          reason.status === 401 &&
          ["access_expired", "unauthenticated"].includes(reason.code)
        ) {
          if (reason.code === "unauthenticated" && !hasReadableCSRFCookie())
            throw reason;
          await ensureSessionFresh(controller.signal);
          return readSession();
        }
        throw reason;
      })
      .then(requireSession)
      .then(async (s) => {
        if (controller.signal.aborted || updateVersion.current !== version)
          return;
        if (staleSession(s)) return;
        const identityChanged = prepareIdentity(s);
        await privateCleanup;
        if (controller.signal.aborted || updateVersion.current !== version)
          return;
        if (staleSession(s)) return;
        setError("");
        setCanonicalLink(null);
        setPublicUnavailable(false);
        setGuest(false);
        guestCleaned.current = false;
        setCSRFToken(s.csrf_token);
        await branchJournal
          .activateAccount(
            s.actor.id,
            s.session_id,
            getSessionGeneration(),
            identityChanged ? undefined : journalCheckpoint,
          )
          .catch(() => {});
        if (controller.signal.aborted || updateVersion.current !== version)
          return;
        setSession((current) => (isOlderSession(s, current) ? current : s));
      })
      .catch((e) => {
        if (controller.signal.aborted || updateVersion.current !== version)
          return;
        if (e instanceof RequestError && e.status === 401) {
          setSession(null);
          setError("");
          setPublicUnavailable(false);
          if (!guestCleaned.current) {
            guestCleaned.current = true;
            void clearPrivateSession(true);
          }
          setGuest(true);
        } else {
          setCanonicalLink(
            e instanceof RequestError &&
              ["origin_forbidden", "origin_mismatch"].includes(e.code)
              ? canonicalAuthLink(e.meta, window.location.href)
              : null,
          );
          setError("暂时无法确认登录状态");
          setGuest(false);
          setPublicUnavailable(true);
        }
      });
    return () => {
      controller.abort();
      cancelRetry?.();
    };
  }, [pathname, retry]);
  useEffect(
    () =>
      subscribeSessionInvalidation(() => {
        ++updateVersion.current;
        guestCleaned.current = true;
        setSession(null);
        setPublicUnavailable(false);
        setError("");
        setGuest(true);
        void clearPrivateSession(true);
      }),
    [],
  );
  useEffect(() => {
    configureSessionRenewal(null, () => {});
    setSessionRecovery(async (signal) => {
      await ensureSessionFresh(signal);
    });
    return () => {
      setSessionRecovery(null);
      disposeSessionRenewal();
    };
  }, []);
  useEffect(() => {
    configureSessionRenewal(session, (next) => {
      setSession((current) => (isOlderSession(next, current) ? current : next));
      setError("");
      setPublicUnavailable(false);
      setGuest(false);
    });
  }, [session]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let failures = 0;
    const observedAt = Date.now();
    const schedule = (backoff?: number) => {
      clearTimeout(timer);
      if (
        !active ||
        !session ||
        document.visibilityState === "hidden" ||
        navigator.onLine === false
      )
        return;
      if (session.session_protocol !== "v2") return;
      const remaining =
        Math.min(
          Date.parse(session.refresh_after_at!),
          Date.parse(session.idle_expires_at),
        ) -
        Date.parse(session.server_time) -
        (Date.now() - observedAt);
      // Past/coalesced receipts get a bounded cooldown, never a zero-delay loop.
      const delay = remaining > 0 ? remaining : 60000;
      timer = setTimeout(() => {
        void ensureSessionFresh()
          .then(() => {
            failures = 0;
            // New receipts reschedule via [session]; identical/coalesced ones cool down.
            schedule(60000);
          })
          .catch((reason: unknown) => {
            if (
              !active ||
              document.visibilityState === "hidden" ||
              navigator.onLine === false
            )
              return;
            if (reason instanceof RequestError && reason.status === 401) return;
            if (reason instanceof RequestError)
              setError("登录续期暂不可用，正在自动重试。");
            failures = Math.min(failures + 1, 5);
            const budget =
              reason instanceof RequestError
                ? reason.meta?.retry_after_seconds
                : undefined;
            const retryAfter =
              typeof budget === "number" &&
              Number.isInteger(budget) &&
              budget >= 0 &&
              budget <= 86400
                ? budget * 1000
                : 0;
            schedule(
              Math.max(Math.min(5000 * 2 ** (failures - 1), 60000), retryAfter),
            );
          });
      }, backoff ?? delay);
    };
    const foreground = (event?: Event) => {
      schedule();
      if (document.visibilityState === "hidden" || navigator.onLine === false)
        return;
      const now = Date.now();
      const isBurstEvent =
        event?.type === "focus" || event?.type === "visibilitychange";
      if (
        isBurstEvent &&
        hasConfirmedSession() &&
        now - lastForegroundCheckAt.current < FOREGROUND_RECHECK_MIN_INTERVAL_MS
      )
        return;
      lastForegroundCheckAt.current = now;
      setRetry((n) => n + 1);
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") clearTimeout(timer);
      else foreground();
    };
    const pageShow = (event: PageTransitionEvent) => {
      // Mount already started the session read. Only a cached page skips mount.
      if (event.persisted) foreground();
    };
    const offline = () => clearTimeout(timer);
    schedule();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", pageShow);
    window.addEventListener("online", foreground);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", foreground);
    const channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel("glowloom-session-identity")
        : null;
    if (channel)
      channel.onmessage = (event) => {
        if (
          event.data?.type === "identity-changed" &&
          event.data.source !== sessionIdentitySource
        ) {
          branchJournal.invalidateObservedIdentity();
          void projectIntentStore.invalidate("passive_expiry");
          foreground();
        }
      };
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pageshow", pageShow);
      window.removeEventListener("online", foreground);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", foreground);
      channel?.close();
    };
  }, [session]);
  const {
    query: { data: preferences },
  } = useAccountPreferences(session?.actor.id);
  const accountTheme = preferences?.theme;
  const restoreTheme = useEffectEvent((value: string) => setTheme(value));
  useEffect(() => {
    if (accountTheme && ["light", "dark", "system"].includes(accountTheme))
      restoreTheme(accountTheme);
  }, [session?.actor.id, accountTheme]);
  const retrySession = useCallback(() => {
    setError("");
    setRetry((n) => n + 1);
  }, []);
  return (
    <SessionContext.Provider value={session}>
      <SessionUpdateContext.Provider
        value={(next) => {
          if (isOlderSession(next, session)) return;
          const version = ++updateVersion.current;
          setError("");
          setPublicUnavailable(false);
          const identityChanged =
            session?.actor.id !== next.actor.id ||
            session?.session_id !== next.session_id;
          if (identityChanged) {
            disposeSessionRenewal();
            setCSRFToken(null);
            setSession(null);
            if (session) void queuePrivateCleanup();
          }
          void privateCleanup.then(async () => {
            if (updateVersion.current !== version) return;
            guestCleaned.current = false;
            if (identityChanged) announceSessionIdentityChange();
            setCSRFToken(next.csrf_token);
            await branchJournal
              .activateAccount(
                next.actor.id,
                next.session_id,
                getSessionGeneration(),
              )
              .catch(() => {});
            if (updateVersion.current !== version) return;
            setGuest(false);
            setSession((current) =>
              isOlderSession(next, current) ? current : next,
            );
          });
        }}
      >
        <SessionStatusContext.Provider
          value={{
            guest,
            resolving: !session && !guest && !publicUnavailable,
            publicUnavailable,
            error,
            canonicalLink,
            retry: retrySession,
          }}
        >
          <AvatarStoreProvider
            identity={session?.actor.id ?? "guest"}
            suppressErrors={publicUnavailable}
          >
            <div key={session?.actor.id ?? "guest"} className="contents">
              {children}
            </div>
          </AvatarStoreProvider>
        </SessionStatusContext.Provider>
      </SessionUpdateContext.Provider>
    </SessionContext.Provider>
  );
}
/** Route policy stays local; identity and theme survive a page remount. */
export function SessionGate({
  children,
  admin = false,
  allowGuest = false,
  loading,
}: {
  children: ReactNode;
  admin?: boolean;
  allowGuest?: boolean;
  loading?: ReactNode;
}) {
  const session = useOptionalSession();
  const status = useContext(SessionStatusContext);
  const router = useRouter();
  if (!status) throw new Error("SessionGate requires SessionProvider");
  const { guest, publicUnavailable, error, canonicalLink, retry } = status;
  useEffect(() => {
    if (guest && !allowGuest)
      router.replace(
        loginLocation(window.location.pathname + window.location.search),
      );
  }, [guest, allowGuest, router]);
  const blocked = !allowGuest && !session;
  let content = children;
  if (blocked && error) {
    content = (
      <ApplicationState title={error}>
        {canonicalLink ? (
          <Button asChild size="sm" data-size="feedback">
            <a href={canonicalLink}>使用可信网站地址打开</a>
          </Button>
        ) : (
          <Button size="sm" data-size="feedback" onClick={retry}>
            重试
          </Button>
        )}
      </ApplicationState>
    );
  } else if (!session && (!allowGuest || (!guest && !publicUnavailable))) {
    content = loading ?? <ApplicationLoading message="正在验证登录状态…" />;
  } else if (admin && !isPlatformAdmin(session?.actor.platform_role)) {
    content = (
      <ApplicationState title="需要管理员权限">
        <Button onClick={() => router.replace("/")}>返回创作</Button>
      </ApplicationState>
    );
  }
  const recoverInPage = error && !blocked;
  return (
    <>
      <FeedbackToast
        toastId={SESSION_STATUS_TOAST_ID}
        message={recoverInPage && !canonicalLink ? error : ""}
        action={{ label: "重试", onClick: retry }}
      />
      {recoverInPage && canonicalLink ? (
        <FeedbackAlert
          title={error}
          tone="error"
          actions={
            <Button asChild variant="outline" size="sm" data-size="feedback">
              <a href={canonicalLink}>使用可信网站地址打开</a>
            </Button>
          }
        />
      ) : null}
      {content}
    </>
  );
}
export function clearPrivateResources() {
  return queuePrivateCleanup({ retainWriter: true });
}
export async function clearPrivateSession(preserveInput = false) {
  disposeSessionRenewal();
  setCSRFToken(null);
  await queuePrivateCleanup(
    preserveInput ? { preserveInput: true } : undefined,
  );
}
export async function revokeSession(session: API.EmailSessionView) {
  if (!isCurrentSession(session)) throw sessionCancellation();
  const generation = getSessionGeneration();
  // Logout intent destroys local recovery even if the server reports it already expired.
  // This queue does not block the DELETE or remove its Origin/CSRF proof.
  void queuePrivateCleanup({ logoutSession: session.session_id });
  await deleteSession({ id: session.session_id }, { sessionRecovery: "never" });
  if (generation !== getSessionGeneration()) return;
  announceSessionIdentityChange();
  notifySessionInvalidation(generation);
  // The root subscriber clears proof immediately and queues private draft cleanup.
  if (generation === getSessionGeneration()) await clearPrivateSession();
  else await privateCleanup;
}
