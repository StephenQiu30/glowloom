import { PageLayout } from "@/components/layout/page-layout";
import { TeamDirectory } from "@/components/teams/team-directory";
export const metadata = { title: "我的团队" };
export default function Page() {
  return (
    <PageLayout screen="teams">
      <TeamDirectory />
    </PageLayout>
  );
}
