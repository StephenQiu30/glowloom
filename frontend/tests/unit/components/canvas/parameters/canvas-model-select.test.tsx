import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const state = (() => ({ retry: mockFn().mockResolvedValue([]) }))();

jest.doMock("swr", () => ({
  __esModule: true,
  default: () => ({ data: [], mutate: state.retry }),
}));

jest.doMock(
  "@/components/canvas/runtime/components/account/account-provider",
  () => ({
    useAccount: () => ({
      account: { id: "canvas-test" },
      ready: true,
      signingOut: false,
    }),
  }),
);

jest.doMock("@/components/canvas/runtime/store/account-slice", () => ({
  accountScope: () => "canvas-test",
}));

jest.doMock(
  "@/components/canvas/runtime/components/feedback/error-notification",
  () => ({ useErrorNotification: mockFn(), notifyError: mockFn() }),
);

const { CanvasModelSelect } =
  require("@/components/canvas-editor/parameters/canvas-model-select.tsx") as typeof import("@/components/canvas-editor/parameters/canvas-model-select.tsx");

afterEach(cleanup);
it("无模型时从模型菜单重试，不触发模型选择或丢失已有模型", () => {
  const select = mockFn();
  render(
    <CanvasModelSelect
      type="image"
      selected={{ connectionId: "saved", modelId: "model" }}
      onSelect={select}
    />,
  );
  expect(screen.queryByRole("button", { name: "重新读取模型" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "生成模型" }), {
    key: "ArrowDown",
  });
  expect(
    screen
      .getByRole("option", { name: "已保存的模型" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("option", { name: "重新读取模型" }));
  expect(state.retry).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});
