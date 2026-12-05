import { PageLayout } from "@/components/layout/page-layout";
import { CreateTeamPage } from "../_components/create-team-page";

export const metadata = { title: "创建团队" };

export default function Page() {
  return (
    <PageLayout screen="teams">
      <CreateTeamPage />
    </PageLayout>
  );
}
