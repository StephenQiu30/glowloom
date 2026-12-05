import { proxyActivities } from '@temporalio/workflow';
import type {
  ProjectEvidenceIndexActivities,
  ProjectEvidenceIndexLease,
  ProjectEvidenceIndexOutcome,
} from '../project-evidence-index.contracts.js';

const activities = proxyActivities<ProjectEvidenceIndexActivities>({
  scheduleToCloseTimeout: '75 seconds',
  startToCloseTimeout: '45 seconds',
  retry: { maximumAttempts: 3 },
});

// Workflow history contains a lease and a count, never source text or vectors.
export async function projectEvidenceIndexWorkflow(
  lease: ProjectEvidenceIndexLease,
): Promise<ProjectEvidenceIndexOutcome> {
  return activities.copyProjectEvidenceIndexPage(lease);
}
