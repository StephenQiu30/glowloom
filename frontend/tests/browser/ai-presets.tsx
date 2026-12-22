/** Synthetic channel. Browser tests must intercept all API requests. */
import React from "react";
import { createRoot } from "react-dom/client";
import { ChannelPricingReview } from "../../src/components/ai-service/channel-pricing-review";
import "../../src/app/globals.css";
const root = createRoot(document.getElementById("root")!);
root.render(
  <ChannelPricingReview
    channelID="fixture"
    selections={[
      { upstream_model_id: "video", display_name: "Seedance 2.0" },
      { upstream_model_id: "image", display_name: "Seedream 5.5" },
    ]}
    onClose={() => root.unmount()}
    onSaved={() => {}}
  />,
);
