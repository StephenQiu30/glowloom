/** Synthetic channel & billing config fixture. Browser tests must intercept all API requests. */
import React from "react";
import { createRoot } from "react-dom/client";
import { BillingConfigDialog } from "../../src/components/ai-service/billing-config-dialog";
import { ChannelEditorDialog } from "../../src/components/ai-service/channel-editor-dialog";
import "../../src/app/globals.css";

const root = createRoot(document.getElementById("root")!);
root.render(
  new URLSearchParams(location.search).has("billing") ? (
    <BillingConfigDialog
      open
      config={{
        micros_per_credit: 100_000,
        usd_to_cny_rate: "8",
        default_sale_multiplier: "1.1",
      }}
      onOpenChange={() => root.unmount()}
      onSaved={() => {}}
    />
  ) : (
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
  ),
);
