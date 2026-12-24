import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
const confirmation = { proof: "signed" };
const previewMediaRoute = jest.fn<(body: API.DirectReview) => Promise<unknown>>(
  async () => ({
    confirmation,
    credits: 25,
    example: "720p",
    rates: [{ metric: "video.reference.720p", purchase: "42", sale: "63" }],
  }),
);
const previewDirectText = jest.fn<(body: API.DirectReview) => Promise<unknown>>(
  async () => ({
    confirmation,
    peak: { credits: 1, purchase: { input: "2" }, sale: { input: "3" } },
  }),
);
const confirmMediaRoute = jest.fn<
  (body: API.DirectConfirmation) => Promise<unknown>
>(async () => ({}));
const confirmDirectText = jest.fn<
  (body: API.DirectConfirmation) => Promise<unknown>
>(async () => ({}));
jest.doMock("@/api/aiGateway", () => ({
  previewMediaRoute,
  previewDirectText,
  confirmDirectText,
  confirmMediaRoute,
}));
jest.doMock("@/components/feedback/notification", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
const { OfficialReview } =
  require("@/components/ai-service/official-review") as typeof import("@/components/ai-service/official-review");
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});
for (const media of [true, false]) {
  it(media ? "媒体核价后修改倍率须重算" : "文本核价按原签名发布", async () => {
    const onPublished = jest.fn(async () => {});
    render(
      <OfficialReview
        modelID="m"
        route={{
          id: "r",
          can_review_media: media,
          can_review_text: !media,
          review_currency: media ? "CNY" : "USD",
        }}
        config={{
          micros_per_credit: 100000,
          usd_to_cny_rate: "7",
          default_sale_multiplier: "1.5",
        }}
        onPublished={onPublished}
      />,
    );
    fireEvent.click(screen.getByText("试算积分"));
    await screen.findByText("按公示价采购并发布");
    const confirm = media ? confirmMediaRoute : confirmDirectText;
    expect(confirm).not.toHaveBeenCalled();
    if (media) {
      expect(screen.getByText("720p · 25 积分")).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "2" } });
      expect(screen.queryByText("按公示价采购并发布")).toBeNull();
      fireEvent.click(screen.getByText("试算积分"));
    } else {
      expect(previewDirectText).toHaveBeenCalledWith(
        expect.objectContaining({ fx: "7", model_id: "m", route_id: "r" }),
      );
    }
    fireEvent.click(await screen.findByText("按公示价采购并发布"));
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(confirmation);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
}
