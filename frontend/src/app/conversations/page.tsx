import { ConversationPage } from "@/components/conversations/conversation-page";
import { PageLayout } from "@/components/layout/page-layout";
import { isProjectID } from "@/components/projects/project";
import {
  creationTypes,
  executableCreationType,
} from "@/components/generation/creation-types";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    projectId?: string;
    scope?: string;
    operation?: string;
    draft?: string;
    type?: string;
  }>;
}) {
  const { projectId, scope, operation, draft, type } = await searchParams;
  const creationType = creationTypes.find((item) => item.id === type)?.id;
  const generation =
    isProjectID(projectId) &&
    isProjectID(scope) &&
    isProjectID(operation) &&
    isProjectID(draft) &&
    creationType &&
    executableCreationType(creationType)
      ? { operationID: operation, draftID: draft, type: creationType }
      : undefined;
  return (
    <PageLayout screen="conversations" hideSearch>
      <ConversationPage
        projectID={isProjectID(projectId) ? projectId : undefined}
        sourceScope={generation ? scope : undefined}
        generation={generation}
      />
    </PageLayout>
  );
}
