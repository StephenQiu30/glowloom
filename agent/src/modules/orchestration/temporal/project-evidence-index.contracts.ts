export const projectEvidenceIndexWorkflowType = 'projectEvidenceIndexWorkflow';

export interface ProjectEvidenceIndexLease {
  generation: string;
  owner: string;
  epoch: number;
}

export interface ProjectEvidenceIndexOutcome {
  accepted: number;
  stopped: boolean;
  keepPolling?: boolean;
}

export interface ProjectEvidenceIndexActivities {
  copyProjectEvidenceIndexPage(
    lease: ProjectEvidenceIndexLease,
  ): Promise<ProjectEvidenceIndexOutcome>;
}

export type RunProjectEvidenceIndexPage = (
  lease: ProjectEvidenceIndexLease,
) => Promise<ProjectEvidenceIndexOutcome>;
