export const projectEvidenceShadowWorkflowType =
  'projectEvidenceShadowWorkflow';

export interface ProjectEvidenceShadowLease {
  generation: string;
  owner: string;
  epoch: number;
}

export interface ProjectEvidenceShadowOutcome {
  accepted: number;
  stopped: boolean;
}

export interface ProjectEvidenceShadowActivities {
  copyProjectEvidenceShadowPage(
    lease: ProjectEvidenceShadowLease,
  ): Promise<ProjectEvidenceShadowOutcome>;
}

export type RunProjectEvidenceShadowPage = (
  lease: ProjectEvidenceShadowLease,
) => Promise<ProjectEvidenceShadowOutcome>;
