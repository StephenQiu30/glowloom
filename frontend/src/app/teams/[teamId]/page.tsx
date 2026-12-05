import { notFound } from "next/navigation";
import { isResourceUUID } from "@/components/layout/routes";
import { PageLayout } from "@/components/layout/page-layout";
import { TeamsManagement } from "../_components/teams-management";
export const metadata = { title: "团队管理" };
export default async function Page({
  params,
}: {
  params: Promise<{ teamId: string }>;
}) {
  const { teamId } = await params;
  if (!isResourceUUID(teamId)) notFound();
  return (
    <PageLayout screen="teams">
      <TeamsManagement teamID={teamId} />
    </PageLayout>
  );
}
