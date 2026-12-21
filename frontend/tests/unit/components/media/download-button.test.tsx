import { render, findFeedback } from "../../../feedback";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { DownloadButton } from "@/components/media/download-button";
import { RequestError } from "@/lib/request";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  restoreGlobals();
});
it("下载生成 API 返回的原始二进制并释放临时地址", async () => {
  const blob = new Blob([new Uint8Array([0, 255, 1])]);
  const create = mockFn(() => "blob:download");
  const revoke = mockFn();
  stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe("原件.png");
      expect(this.href).toBe("blob:download");
      expect(this.isConnected).toBe(true);
    });
  const load = mockFn(async () => blob);
  render(
    <DownloadButton load={load} filename="原件.png">
      下载原件
    </DownloadButton>,
  );
  fireEvent.click(screen.getByRole("button", { name: "下载原件" }));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:download"));
  expect(create).toHaveBeenCalledWith(blob);
  expect(click).toHaveBeenCalledTimes(1);
  expect(document.querySelector("a[download]")).toBeNull();
});
it.each([403, 404])("原件不可用时不鼓励重试（%i）", async (status) => {
  const load = mockFn().mockRejectedValue(
    new RequestError("unavailable", status),
  );
  render(
    <DownloadButton load={load} filename="原件.png">
      下载原件
    </DownloadButton>,
  );
  fireEvent.click(screen.getByRole("button", { name: "下载原件" }));
  await screen.findByText("此文件暂不可下载。");
  expect(load).toHaveBeenCalledTimes(1);
});
it("失败不会保存错误响应，显示重试入口并阻止重复请求", async () => {
  let reject!: (error: Error) => void;
  const load = mockFn(
    () =>
      new Promise<Blob>((_, fail) => {
        reject = fail;
      }),
  );
  const click = jest.spyOn(HTMLAnchorElement.prototype, "click");
  render(
    <DownloadButton load={load} filename="原件.png">
      下载原件
    </DownloadButton>,
  );
  fireEvent.click(screen.getByRole("button", { name: "下载原件" }));
  const pending = screen.getByRole("button", { name: "正在下载…" });
  fireEvent.click(pending);
  expect(load).toHaveBeenCalledTimes(1);
  reject(new Error("forbidden"));
  await findFeedback();
  expect(click).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "下载原件" }).hasAttribute("disabled"),
  ).toBe(false);
});
