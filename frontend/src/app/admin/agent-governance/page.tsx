import { PageLayout } from "@/components/layout/page-layout";
import { AgentGovernanceConsole } from "./agent-governance-console";

export const metadata = { title: "Agent 治理 · 织光" };

export default function Page() {
  return (
    <PageLayout screen="platform/agent-governance" hideSearch>
      <AgentGovernanceConsole />
    </PageLayout>
  );
}
