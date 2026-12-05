import { proxyActivities } from '@temporalio/workflow';
import type {
  ProjectEvidenceShadowActivities,
  ProjectEvidenceShadowLease,
  ProjectEvidenceShadowOutcome,
} from '../project-evidence-shadow.contracts.js';

const activities = proxyActivities<ProjectEvidenceShadowActivities>({
  scheduleToCloseTimeout: '60 seconds',
  startToCloseTimeout: '25 seconds',
  retry: { maximumAttempts: 3 },
});

// Workflow history contains a lease and a count, never source text or vectors.
export async function projectEvidenceShadowWorkflow(
  lease: ProjectEvidenceShadowLease,
): Promise<ProjectEvidenceShadowOutcome> {
  return activities.copyProjectEvidenceShadowPage(lease);
}
