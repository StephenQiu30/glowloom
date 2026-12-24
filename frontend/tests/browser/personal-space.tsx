/** Test-only browser entry. Uses product components; never contacts a real account. */
import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "../../src/components/auth/session";
import { BasicLayout } from "../../src/components/layout/basic-layout";
import { SpaceProvider } from "../../src/components/spaces/space-context";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { PersonalSpace } from "../../src/app/account/_components/personal-space";
import { installDevelopmentTransport } from "../../src/lib/development-transport";
import { RequestError } from "../../src/lib/request";
import { Toaster } from "../../src/components/feedback/toaster";
import "../../src/app/globals.css";
const scenario = new URLSearchParams(location.search).get("state");
let avatarURL = scenario === "avatar" ? "/brand/logo.svg" : "";
let avatarRequests = 0;
let activityAttempts = 0;
let actor = {
  avatar_asset_id:
    scenario === "avatar" ? "66666666-6666-4666-8666-666666666666" : "",
  id: "11111111-1111-4111-8111-111111111111",
  display_name: "织光创作者",
  email: "profile@example.test",
  bio: "",
  revision: "1",
  status: "active",
  platform_role: "creator",
  capabilities: [],
};
const session = {
  actor,
  session_id: "22222222-2222-4222-8222-222222222222",
  csrf_token: "fixture-only",
  credential_epoch: "1",
  persistent: false,
  last_active_at: new Date().toISOString(),
  absolute_expires_at: new Date(Date.now() + 3600000).toISOString(),
};
installDevelopmentTransport({
  matches: (p) => p === "/tests/browser/personal-space.html",
  request: async (url, options) => {
    if (scenario === "loading")
      await new Promise((resolve) => setTimeout(resolve, 1200));
    if (url === "/api/billing/personal-activity") {
      if (scenario === "activity-retry" && activityAttempts++ === 0)
        throw new RequestError("dependency_unavailable", 503);
      if (scenario === "activity-forbidden")
        throw new RequestError("forbidden", 403);
      const year = Number(options.params?.year ?? 2026);
      return {
        today: "2026-12-04",
        first_year: 2025,
        year,
        days:
          year === 2025
            ? [{ day: "2025-12-31", credits: "7" }]
            : [
                { day: "2026-11-30", credits: "12" },
                { day: "2026-12-02", credits: "25" },
              ],
      };
    }
    if (url === "/api/me/profile-share")
      return { url: new URL("/p/" + "A".repeat(64), location.origin).href };
    if (url === "/api/session") return { ...session, actor };
    if (url === "/api/me/spaces") {
      if (scenario === "avatar")
        await new Promise((resolve) => setTimeout(resolve, 25));
      return {
        items: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            kind: "personal",
            name: "个人空间",
            role: "owner",
            writable: true,
          },
        ],
      };
    }
    if (url === "/api/me/preferences")
      return {
        revision: "1",
        theme: "dark",
        canvas_background: "dots",
        prompt_suffix: "",
      };
    if (url === "/api/me") {
      if (scenario === "error")
        throw new RequestError("dependency_unavailable", 503);
      if (scenario === "forbidden") throw new RequestError("forbidden", 403);
      if (options.method === "PATCH") {
        const b = options.data;
        actor = {
          ...actor,
          display_name: b.display_name ?? actor.display_name,
          bio: b.bio ?? actor.bio,
          avatar_asset_id:
            b.avatar_asset_id === null
              ? ""
              : (b.avatar_asset_id ?? actor.avatar_asset_id),
          revision: String(Number(actor.revision) + 1),
        };
      }
      return actor;
    }
    if (url === "/api/me/avatar/uploads") {
      if (scenario === "upload-error")
        throw new RequestError("dependency_unavailable", 503);
      const file = (options.data as FormData).get("file");
      if (!(file instanceof File))
        throw new RequestError("invalid_request", 422);
      if (avatarURL) URL.revokeObjectURL(avatarURL);
      avatarURL = URL.createObjectURL(file);
      return { id: "55555555-5555-4555-8555-555555555555" };
    }
    if (url === "/api/me/avatar") {
      if (!actor.avatar_asset_id) throw new RequestError("not_found", 404);
      avatarRequests += 1;
      (window as Window & { __avatarRequests?: number }).__avatarRequests =
        avatarRequests;
      if (scenario === "avatar")
        await new Promise((resolve) => setTimeout(resolve, 60));
      return {
        url: avatarURL,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      };
    }
    if (url.includes("library"))
      return {
        current_actor_id: actor.id,
        current_org_id: "33333333-3333-4333-8333-333333333333",
        library_id: "44444444-4444-4444-8444-444444444444",
        scope: { kind: "personal" },
        revision: 1,
        total: 0,
        page: 1,
        page_size: 20,
        items: [],
        folders: [],
      };
    if (url === "/api/projects") return { items: [], next_cursor: null };
    return { items: [], next_cursor: null, as_of: new Date().toISOString() };
  },
});
createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute="class" defaultTheme="dark">
    <TooltipProvider>
      <SessionProvider>
        <SpaceProvider blockUntilReady={scenario !== "avatar"}>
          <BasicLayout screen="account">
            <PersonalSpace />
          </BasicLayout>
        </SpaceProvider>
      </SessionProvider>
    </TooltipProvider>
    <Toaster />
  </ThemeProvider>,
);
