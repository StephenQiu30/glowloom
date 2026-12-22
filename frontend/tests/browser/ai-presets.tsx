/** Synthetic channel. Browser tests must intercept all API requests. */
import { ChannelEditorDialog } from "../../src/components/ai-service/channel-editor-dialog";
import React from "react";
import { createRoot } from "react-dom/client";
import { ChannelPricingReview } from "../../src/components/ai-service/channel-pricing-review";
import "../../src/app/globals.css";
const root = createRoot(document.getElementById("root")!);
root.render(
  new URLSearchParams(location.search).has("connect") ? (
    <ChannelEditorDialog
      open
      presets={[
        {
          id: "deepseek",
          name: "DeepSeek",
          api_format: "openai",
          default_base_url: "https://api.deepseek.com",
          curated_models: [{ id: "preset-only" }],
        },
      ]}
      onOpenChange={() => root.unmount()}
      onSaved={() => {}}
    />
  ) : (
    <ChannelPricingReview
      channelID="fixture"
      selections={[
        { upstream_model_id: "video", display_name: "Seedance 2.0" },
        { upstream_model_id: "image", display_name: "Seedream 5.5" },
      ]}
      onClose={() => root.unmount()}
      onSaved={() => {}}
    />
  ),
);
