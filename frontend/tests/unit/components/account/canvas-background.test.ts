import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { SWRConfig } from "swr";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../test-mocks";
import { RequestError } from "@/lib/request";

jest.doMock("@/api/identity", () => ({
  getMyPreferences: mockFn(),
  updateMyPreferences: mockFn(),
}));

const { getMyPreferences, updateMyPreferences } =
  require("@/api/identity") as typeof import("@/api/identity");
const { useCanvasBackground, backgroundIdentity } =
  require("@/components/canvas/hooks/use-canvas-background") as typeof import("@/components/canvas/hooks/use-canvas-background");

const initial: API.PreferencesView = {
  canvas_background: "dots",
  theme: "dark",
  prompt_suffix: "",
  revision: "1",
};
function wrapper({ children }: { children: ReactNode }) {
  return createElement(
    SWRConfig,
    { value: { provider: () => new Map(), dedupingInterval: 0 } },
    children,
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  mockedFunction(getMyPreferences).mockResolvedValue(initial);
});
afterEach(cleanup);
it("自动恢复中断的画布偏好读取，不重放偏好写入", async () => {
  jest.useFakeTimers();
  try {
    mockedFunction(getMyPreferences)
      .mockRejectedValueOnce(new RequestError("dependency_unavailable", 503))
      .mockResolvedValueOnce({ ...initial, canvas_background: "lines" });
    const { result } = renderHook(
      () => {
        const [mode, , { error }] = useCanvasBackground("outage");
        return { mode, error };
      },
      { wrapper },
    );
    await act(() => jest.advanceTimersByTimeAsync(1));
    expect(result.current.error).toBeInstanceOf(RequestError);
    await act(() => jest.advanceTimersByTimeAsync(6500));
    expect(result.current.error).toBeUndefined();
    expect(result.current.mode).toBe("lines");
    expect(getMyPreferences).toHaveBeenCalledTimes(2);
    expect(updateMyPreferences).not.toHaveBeenCalled();
  } finally {
    mockedFunction(getMyPreferences).mockReset();
    jest.useRealTimers();
  }
});
it("shares one preference read across consumers and publishes the CAS receipt", async () => {
  const { result } = renderHook(
    () => [useCanvasBackground("a"), useCanvasBackground("a")] as const,
    { wrapper },
  );
  await waitFor(() => expect(result.current[0][2].data).toEqual(initial));
  expect(getMyPreferences).toHaveBeenCalledTimes(1);
  const saved = {
    ...initial,
    canvas_background: "lines" as const,
    revision: "2",
  };
  mockedFunction(updateMyPreferences).mockResolvedValue(saved);
  await act(() => result.current[0][1]("lines"));
  expect(updateMyPreferences).toHaveBeenCalledWith(
    {
      expected_revision: "1",
      canvas_background: "lines",
    },
    undefined,
  );
  expect(getMyPreferences).toHaveBeenCalledTimes(1);
  expect(result.current[0][0]).toBe("lines");
  expect(result.current[1][0]).toBe("lines");
});
it("retains the last confirmed value after a failed write", async () => {
  const { result } = renderHook(() => useCanvasBackground("a"), { wrapper });
  await waitFor(() => expect(result.current[2].data).toBeDefined());
  mockedFunction(updateMyPreferences).mockRejectedValue(new Error("conflict"));
  await act(async () => {
    await expect(result.current[1]("blank")).rejects.toThrow("conflict");
  });
  expect(result.current[0]).toBe("dots");
});
it("revalidates a changed server value and isolates identities", async () => {
  const { result, rerender } = renderHook(({ id }) => useCanvasBackground(id), {
    wrapper,
    initialProps: { id: "a" },
  });
  await waitFor(() => expect(result.current[2].data).toBeDefined());
  mockedFunction(getMyPreferences).mockResolvedValue({
    ...initial,
    canvas_background: "blank",
  });
  await act(async () => {
    await result.current[2].mutate();
  });
  expect(result.current[0]).toBe("blank");
  mockedFunction(getMyPreferences).mockResolvedValue(initial);
  rerender({ id: "b" });
  await waitFor(() => expect(result.current[0]).toBe("dots"));
});
it("normalizes canvas account identities", () => {
  expect(
    backgroundIdentity("glowloom:canvas-view:v1:a:team:project:canvas"),
  ).toBe("a");
  expect(
    backgroundIdentity("glowloom:canvas-view:v1:team:USER%3Aa:canvas"),
  ).toBe("a");
  expect(
    backgroundIdentity("glowloom:canvas-view:v1:LOCAL:LOCAL:canvas"),
  ).toBeUndefined();
});
