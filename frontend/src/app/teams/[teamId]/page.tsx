import { PageLayout } from "@/components/layout/page-layout";
import { TeamsPage } from "../_components/teams-page";
export const metadata = { title: "团队管理" };
export default async function Page({
  params,
}: {
  params: Promise<{ teamId: string }>;
}) {
  const { teamId } = await params;
  return (
    <PageLayout screen="teams">
      <TeamsPage key={teamId} teamID={teamId} />
    </PageLayout>
  );
}
