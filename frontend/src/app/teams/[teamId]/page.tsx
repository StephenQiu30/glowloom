import { PageLayout } from "@/components/layout/page-layout";
import { TeamDetails } from "@/components/teams/team-details";
export const metadata = { title: "团队管理" };
export default async function Page({
  params,
}: {
  params: Promise<{ teamId: string }>;
}) {
  const { teamId } = await params;
  return (
    <PageLayout screen="teams">
      <TeamDetails key={teamId} id={teamId} />
    </PageLayout>
  );
}
