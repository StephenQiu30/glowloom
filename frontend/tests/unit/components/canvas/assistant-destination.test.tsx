import type { createCanvasAssistantAdoption } from "@/components/canvas/assistant/canvas-assistant-adoption";
import { afterEach, expect, it, jest } from "@jest/globals";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { useMediaDestination } from "@/components/canvas/assistant/use-media-destination";

function setup() {
  const adoptMedia = jest.fn<
    ReturnType<typeof createCanvasAssistantAdoption>["adoptMedia"]
  >(async () => {});
  const owner = {
    mediaTarget: (id: string) => ({
      id,
      title: "雨夜站台",
      stamp: "pin-" + id,
    }),
    adoptMedia,
    adoptText: async () => {},
  };
  function Card({
    session = "first",
    target = "a",
  }: {
    session?: string;
    target?: string;
  }) {
    const { adopt, dialog } = useMediaDestination(owner, [target], session);
    return (
      <>
        <button onClick={() => void adopt!("source", "image", 7)}>采用</button>
        {dialog}
      </>
    );
  }
  const page = render(<Card />);
  fireEvent.click(screen.getByRole("button", { name: "采用" }));
  return { adoptMedia, Card, ...page };
}
afterEach(cleanup);
it("等待作者选择新建或替换，不能随当前选区改写其他节点", async () => {
  const { adoptMedia, Card, rerender } = setup();
  expect(
    await screen.findByRole("dialog", { name: "采用到画布" }),
  ).toBeTruthy();
  expect(screen.getByText(/雨夜站台/)).toBeTruthy();
  expect(adoptMedia).not.toHaveBeenCalled();
  rerender(<Card target="b" />);
  fireEvent.click(screen.getByRole("button", { name: "替换所选节点" }));
  await waitFor(() => expect(adoptMedia).toHaveBeenCalledTimes(1));
  expect(adoptMedia).toHaveBeenCalledWith(
    "source",
    "image",
    7,
    expect.objectContaining({ id: "a", stamp: "pin-a" }),
    expect.any(AbortSignal),
  );
});
it("切换对话后取消悬而未决的采用", async () => {
  const { adoptMedia, Card, rerender } = setup();
  expect(await screen.findByRole("dialog")).toBeTruthy();
  rerender(<Card session="second" />);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(adoptMedia).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "采用" }));
  fireEvent.click(await screen.findByRole("button", { name: "新建节点" }));
  await waitFor(() => expect(adoptMedia).toHaveBeenCalledTimes(1));
  expect(adoptMedia).toHaveBeenCalledWith(
    "source",
    "image",
    7,
    undefined,
    expect.any(AbortSignal),
  );
});
