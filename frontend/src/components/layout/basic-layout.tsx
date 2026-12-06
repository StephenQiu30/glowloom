"use client";
import { AccountLogoutDialog } from "@/components/account/account-logout-dialog";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { SpaceGate } from "@/components/spaces/space-context";
import {
  SessionGate,
  useOptionalSession,
  useSessionUpdate,
} from "@/components/auth/session";
import { AuthDialog, type AuthMode } from "@/components/auth/auth-dialog";
import { authenticationReturn } from "@/components/auth/auth-return";
import { pendingInvitation } from "@/components/auth/invitation-continuity";
import { useSidebar } from "@/components/ui/sidebar";
import { ProductSidebarProvider as SidebarProvider } from "@/components/layout/product-sidebar";
import { ProductNavigation } from "./product-navigation";
import { PageOptionsContext, type PageOptions } from "./page-layout";
import {
  requiresPlatformAdmin,
  resolveAdminSection,
  type Screen,
} from "./routes";
import { AdminWorkspace } from "@/components/governance/admin-layout";
import {
  PageToolbarContext,
  PageActionsContext,
  type PageActionsRegistration,
} from "./page-toolbar";
import { ProductSearch, type PageSearch } from "./product-search";
import { ApplicationLoading } from "./application-state";
import { loadingLayoutForScreen } from "./loading-state";
import { ScreenLoading } from "./route-loading";
const LoginContext = createContext<() => void>(() => {});
export function useLoginDialog() {
  return useContext(LoginContext);
}
const sidebarPreferenceEvent = "glowloom:sidebar-preference";
function subscribeSidebarPreference(onChange: () => void) {
  window.addEventListener(sidebarPreferenceEvent, onChange);
  return () => window.removeEventListener(sidebarPreferenceEvent, onChange);
}
function getSidebarPreference() {
  return !document.cookie.split("; ").includes("sidebar_state=false");
}
function setSidebarPreference(open: boolean) {
  document.cookie = `sidebar_state=${open}; path=/; max-age=604800; SameSite=Lax`;
  window.dispatchEvent(new Event(sidebarPreferenceEvent));
}

function Shell({
  screen,
  children,
  contentKey,
  initialAuthMode,
  search,
}: {
  screen: Screen;
  children: ReactNode;
  contentKey?: string;
  initialAuthMode?: AuthMode;
  search?: PageSearch;
}) {
  const [pageOptions, setPageOptions] = useState<PageOptions | null>(null);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const [filtersTarget, setFiltersTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const [actionsRegistration, setActionsRegistration] =
    useState<PageActionsRegistration | null>(null);
  const actionsContext = useMemo(
    () => ({
      target: actionsTarget,
      filtersTarget,
      setPresentation: setActionsRegistration,
    }),
    [actionsTarget, filtersTarget],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const currentOptions = pageOptions?.screen === screen ? pageOptions : null;
  const pageSearch = currentOptions ? currentOptions.search : search;
  const showPageSearch =
    pageSearch &&
    !currentOptions?.hideSearch &&
    !["home", "canvas-home", "ai-tools"].includes(screen);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [contentKey, screen]);
  const session = useOptionalSession();
  const adminSection = resolveAdminSection(screen);
  const page = (
    <SpaceGate
      loading={<ScreenLoading screen={screen} message="正在确认创作归属…" />}
    >
      {children}
    </SpaceGate>
  );
  const updateSession = useSessionUpdate();
  const router = useRouter();
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const mobileNavigationTrigger = useRef<HTMLButtonElement>(null);
  const [auth, setAuth] = useState(Boolean(initialAuthMode));
  const [closedAuthMode, setClosedAuthMode] = useState<AuthMode | null>(null);
  const authenticated = !!session;
  const authOpen =
    !authenticated &&
    (auth || Boolean(initialAuthMode && closedAuthMode !== initialAuthMode));
  useEffect(() => {
    if (authenticated && initialAuthMode)
      router.replace(
        pendingInvitation()
          ? "/invitations"
          : authenticationReturn(window.location.search),
      );
  }, [authenticated, initialAuthMode, router]);
  const [logout, setLogout] = useState(false);
  return (
    <LoginContext.Provider value={() => setAuth(true)}>
      <a
        className="product-skip-link sr-only focus:not-sr-only"
        href="#main-content"
      >
        跳转到主要内容
      </a>
      {screen === "short-drama" && contentKey?.startsWith("/short-drama/") ? (
        <main id="main-content" tabIndex={-1} className="h-dvh w-full min-w-0">
          {page}
        </main>
      ) : (
        <ProductNavigation
          floating={screen === "short-drama" ? true : undefined}
          screen={screen}
          onMobileCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!auth) mobileNavigationTrigger.current?.focus();
          }}
          toolbarRef={setToolbarTarget}
          actor={session?.actor}
          isMobile={isMobile}
          navigationOpen={openMobile}
          navigationTriggerRef={mobileNavigationTrigger}
          onOpenNavigation={() => setOpenMobile(true)}
          onLogin={() => setAuth(true)}
          onLogout={() => setLogout(true)}
        >
          <main
            id="main-content"
            ref={scrollRef}
            tabIndex={-1}
            className="product-main"
          >
            <div className="product-page-bar">
              <div className="product-page-filters" ref={setFiltersTarget} />
              <div
                className="product-page-tools"
                role="group"
                aria-label="页面工具"
              >
                {showPageSearch && (
                  <ProductSearch
                    search={pageSearch}
                    hidden={
                      actionsRegistration?.presentation === "replace-base"
                    }
                  />
                )}
                <div
                  className="product-page-tools-slot"
                  ref={setActionsTarget}
                />
              </div>
            </div>
            <PageOptionsContext.Provider value={setPageOptions}>
              <PageToolbarContext.Provider value={toolbarTarget}>
                <PageActionsContext.Provider value={actionsContext}>
                  {adminSection ? (
                    <AdminWorkspace>{page}</AdminWorkspace>
                  ) : (
                    page
                  )}
                </PageActionsContext.Provider>
              </PageToolbarContext.Provider>
            </PageOptionsContext.Provider>
          </main>
        </ProductNavigation>
      )}
      <AuthDialog
        fallbackFocusRef={mobileNavigationTrigger}
        open={authOpen}
        initialMode={initialAuthMode}
        onOpenChange={(value) => {
          setAuth(value);
          if (!value && initialAuthMode) setClosedAuthMode(initialAuthMode);
          if (!value && initialAuthMode) router.replace("/");
        }}
        onAuthenticated={(value) => {
          updateSession(value);
          setAuth(false);
          if (initialAuthMode) setClosedAuthMode(initialAuthMode);
          if (initialAuthMode)
            router.replace(authenticationReturn(window.location.search));
        }}
      />
      <AccountLogoutDialog open={logout} onOpenChange={setLogout} />
    </LoginContext.Provider>
  );
}
export function BasicLayout({
  screen,
  children,
  contentKey,
  initialSidebarOpen = true,
  allowGuest = false,
  initialAuthMode,
  search,
}: {
  screen: Screen;
  children: ReactNode;
  contentKey?: string;
  initialSidebarOpen?: boolean;
  allowGuest?: boolean;
  initialAuthMode?: AuthMode;
  search?: PageSearch;
}) {
  const sidebarOpen = useSyncExternalStore(
    subscribeSidebarPreference,
    getSidebarPreference,
    () => initialSidebarOpen,
  );
  return (
    <SessionGate
      admin={requiresPlatformAdmin(screen)}
      loading={
        <ApplicationLoading
          message="正在验证登录状态…"
          layout={loadingLayoutForScreen(screen)}
          screen={screen}
          sidebarOpen={sidebarOpen}
        />
      }
      allowGuest={
        allowGuest &&
        (screen === "home" ||
          screen === "explore" ||
          screen === "canvas-home" ||
          screen === "ai-tools" ||
          screen === "invitations" ||
          screen === "short-drama" ||
          screen === "motion-studio" ||
          screen === "marketing-studio" ||
          screen === "assets")
      }
    >
      <SidebarProvider
        className="product-shell"
        open={sidebarOpen}
        onOpenChange={setSidebarPreference}
      >
        <Shell
          screen={screen}
          contentKey={contentKey}
          initialAuthMode={initialAuthMode}
          search={search}
        >
          {children}
        </Shell>
      </SidebarProvider>
    </SessionGate>
  );
}
