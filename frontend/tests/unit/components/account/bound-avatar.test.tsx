import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const imageCallbacks: Array<(status: string) => void> = [];

jest.doMock("@/components/ui/avatar", () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  AvatarImage: ({
    src,
    alt,
    onLoadingStatusChange,
  }: {
    src: string;
    alt: string;
    onLoadingStatusChange?: (status: string) => void;
  }) => {
    if (onLoadingStatusChange) imageCallbacks.push(onLoadingStatusChange);
    return <span role="img" aria-label={alt} data-src={src} />;
  },
  AvatarFallback: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

const { BoundAvatar } =
  require("@/components/account/avatar-editor") as typeof import("@/components/account/avatar-editor");
const { sessionCancellation } =
  require("@/lib/request") as typeof import("@/lib/request");

afterEach(() => {
  imageCallbacks.length = 0;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  cleanup();
});

it("成员头像从已绑定变为空时立即清除旧URL", async () => {
  const load = mockFn().mockResolvedValue({
    url: "https://example.com/old",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  const view = render(<BoundAvatar assetID="old" load={load} />);
  await waitFor(() =>
    expect(screen.getByRole("img")).toHaveProperty(
      "dataset.src",
      "https://example.com/old",
    ),
  );
  view.rerender(<BoundAvatar assetID="" load={load} />);
  expect(screen.getByRole("img").getAttribute("data-src")).toBeNull();
});

it("多个同 key BoundAvatar 共享 Zustand 缓存并去重请求", async () => {
  const load = mockFn().mockResolvedValue({
    url: "https://example.com/shared",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  const view = render(
    <>
      <BoundAvatar assetID="a1" cacheKey="me:u1" label="顶栏" load={load} />
      <BoundAvatar assetID="a1" cacheKey="me:u1" label="菜单" load={load} />
    </>,
  );
  await waitFor(() => {
    const imgs = screen.getAllByRole("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toHaveProperty("dataset.src", "https://example.com/shared");
    expect(imgs[1]).toHaveProperty("dataset.src", "https://example.com/shared");
  });
  expect(load).toHaveBeenCalledTimes(1);

  view.rerender(
    <>
      <BoundAvatar assetID="a1" cacheKey="me:u1" label="顶栏" load={load} />
      <BoundAvatar assetID="a1" cacheKey="me:u1" label="菜单" load={load} />
      <BoundAvatar assetID="a1" cacheKey="me:u1" label="主页" load={load} />
    </>,
  );
  const allImgs = screen.getAllByRole("img");
  expect(allImgs[2]).toHaveProperty(
    "dataset.src",
    "https://example.com/shared",
  );
  expect(load).toHaveBeenCalledTimes(1);
});

it("作用域切换中止请求时不报错，自动重试并成功渲染头像", async () => {
  const load = mockFn()
    .mockRejectedValueOnce(sessionCancellation())
    .mockResolvedValueOnce({
      url: "https://example.com/recovered",
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });
  render(
    <BoundAvatar assetID="a1" cacheKey="me:u1" label="头像" load={load} />,
  );
  await waitFor(() =>
    expect(screen.getByRole("img")).toHaveProperty(
      "dataset.src",
      "https://example.com/recovered",
    ),
  );
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("重新读取头像")).toBeNull();
});

it("页面切后台隐藏后保留有效头像 URL，切回前台不重复请求", async () => {
  const load = mockFn().mockResolvedValue({
    url: "https://example.com/stay",
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  render(
    <BoundAvatar assetID="a1" cacheKey="me:u1" label="头像" load={load} />,
  );
  await waitFor(() =>
    expect(screen.getByRole("img")).toHaveProperty(
      "dataset.src",
      "https://example.com/stay",
    ),
  );
  expect(load).toHaveBeenCalledTimes(1);

  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "hidden",
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(screen.getByRole("img")).toHaveProperty(
    "dataset.src",
    "https://example.com/stay",
  );

  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(screen.getByRole("img")).toHaveProperty(
    "dataset.src",
    "https://example.com/stay",
  );
  expect(load).toHaveBeenCalledTimes(1);
});

it("图片加载失败回调触发时清理脏 URL 并重拉一次", async () => {
  const load = mockFn()
    .mockResolvedValueOnce({
      url: "https://example.com/expired",
      expires_at: new Date(Date.now() + 60000).toISOString(),
    })
    .mockResolvedValueOnce({
      url: "https://example.com/fresh",
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });
  render(
    <BoundAvatar assetID="a1" cacheKey="me:u1" label="头像" load={load} />,
  );
  await waitFor(() =>
    expect(screen.getByRole("img")).toHaveProperty(
      "dataset.src",
      "https://example.com/expired",
    ),
  );
  act(() => {
    imageCallbacks[imageCallbacks.length - 1]?.("error");
  });
  await waitFor(() =>
    expect(screen.getByRole("img")).toHaveProperty(
      "dataset.src",
      "https://example.com/fresh",
    ),
  );
  expect(load).toHaveBeenCalledTimes(2);
});
