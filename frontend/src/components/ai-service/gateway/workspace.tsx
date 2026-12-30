"use client";

import { UnifiedGatewayConsole } from "../unified-gateway-console";
import { RoutingGroups } from "./groups";
import { ServiceRouting } from "./service-routing";
import { GatewayServices } from "./services";
import { GatewayTraffic } from "./traffic";
import type { GatewaySearch, GatewayView } from "./navigation";

export function GatewayWorkspace({
  actorID,
  view,
  query,
}: {
  actorID: string;
  view: GatewayView;
  query: GatewaySearch;
}) {
  switch (view) {
    case "channels":
    case "models":
      return (
        <UnifiedGatewayConsole
          actorID={actorID}
          entry={view === "models" ? "models" : "providers"}
        />
      );
    case "requests":
    case "usage":
      return (
        <GatewayTraffic
          actorID={actorID}
          usage={view === "usage"}
          query={query}
        />
      );
    case "groups":
      if (!query.service) return <RoutingGroups actorID={actorID} />;
      return (
        <ServiceRouting
          key={query.service}
          actorID={actorID}
          id={query.service}
        />
      );
    case "services":
      if (query.service && !query.panel)
        return (
          <ServiceRouting
            key={query.service}
            actorID={actorID}
            id={query.service}
          />
        );
      return (
        <GatewayServices
          key={[view, query.panel, query.service].join("/")}
          actorID={actorID}
          query={query}
        />
      );
  }
}
