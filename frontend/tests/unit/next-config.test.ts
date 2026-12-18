/** @jest-environment node */

import { afterEach, describe, expect, it } from "@jest/globals";

describe("Next.js gateway rewrites (BFF removed)", () => {
  const prevBackend = process.env.GLOWLOOM_BACKEND_ORIGIN;
  const prevCanvas = process.env.GLOWLOOM_CANVAS_LIVE_ORIGIN;

  afterEach(() => {
    if (prevBackend === undefined) delete process.env.GLOWLOOM_BACKEND_ORIGIN;
    else process.env.GLOWLOOM_BACKEND_ORIGIN = prevBackend;
    if (prevCanvas === undefined) delete process.env.GLOWLOOM_CANVAS_LIVE_ORIGIN;
    else process.env.GLOWLOOM_CANVAS_LIVE_ORIGIN = prevCanvas;
  });

  it("forwards all /api/:path* directly to the Go backend gateway via afterFiles rewrites", async () => {
    process.env.GLOWLOOM_BACKEND_ORIGIN = "http://backend:8080";
    process.env.GLOWLOOM_CANVAS_LIVE_ORIGIN = "http://canvas:4410";

    const mod = await import("../../next.config");
    const nextConfig = mod.default;
    const rewrites = await nextConfig.rewrites?.();
    expect(rewrites).toBeTruthy();
    if (!rewrites || Array.isArray(rewrites)) {
      throw new Error("expected structured rewrites");
    }

    expect(rewrites.beforeFiles).toEqual(
      expect.arrayContaining([
        {
          source: "/api/billing/wallet/live",
          destination: "http://backend:8080/api/billing/wallet/live",
        },
        {
          source: "/api/canvases/:id/live",
          destination: "http://canvas:4410/api/canvases/:id/live",
        },
      ]),
    );
    expect(rewrites.afterFiles).toEqual(
      expect.arrayContaining([
        {
          source: "/api/:path*",
          destination: "http://backend:8080/api/:path*",
        },
      ]),
    );
  });
});
