import { PageLayout } from "@/components/layout/page-layout";
import { TeamsManagement } from "./_components/teams-management";
export const metadata = { title: "我的团队" };
export default function Page() {
  return (
    <PageLayout screen="teams">
      <TeamsManagement />
    </PageLayout>
  );
}
