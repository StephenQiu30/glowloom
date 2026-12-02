import { notFound } from "next/navigation";
import { ConversationPage } from "@/components/conversations/conversation-page";
import { PageLayout } from "@/components/layout/page-layout";
import { isProjectID } from "@/components/projects/project";
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ sessionId: string }>;
  searchParams: Promise<{ projectId?: string; sourceScope?: string }>;
}) {
  const [{ sessionId }, { projectId, sourceScope }] = await Promise.all([
    params,
    searchParams,
  ]);
  if (
    !isProjectID(sessionId) ||
    (projectId !== undefined && !isProjectID(projectId)) ||
    (sourceScope !== undefined && !isProjectID(sourceScope))
  )
    notFound();
  return (
    <PageLayout screen="conversations" fullBleed>
      <ConversationPage
        sessionID={sessionId}
        projectID={projectId}
        sourceScope={sourceScope}
      />
    </PageLayout>
  );
}
