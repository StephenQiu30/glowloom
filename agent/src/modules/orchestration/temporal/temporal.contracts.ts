export const stageDagWorkflowType = 'stageDagWorkflow';
export const stageApprovalSignalName = 'stageApprovalDecision';
export const knowledgeIngestWorkflowType = 'knowledgeIngestWorkflow';

export interface FrozenDagNode {
  id: string;
  title: string;
  skill: string;
  after: string[];
  requiresApproval?: boolean;
  /** Only a frozen owner capability can opt into parallel read retries. */
  capability?: {
    capabilityId: string;
    contractVersion: 'v1';
    effect: 'read' | 'write';
    replay: 'safe' | 'idempotent' | 'unsafe';
  };
}

export interface StageDagInput {
  plan?: {id: string; version: number};
  runId: string;
  projectId: string;
  nodes: FrozenDagNode[];
}

export interface StageNodeOutput {
  nodeId: string;
  title: string;
  text: string;
}

export interface StageApprovalPayload {
  nodeId: string;
  decisionId: string;
  approved: boolean;
}

export interface StageDagActivities {
  executeDagNode(input: {
    plan?: StageDagInput['plan'];
    runId: string;
    projectId: string;
    node: FrozenDagNode;
    upstream: StageNodeOutput[];
    decisionId?: string;
  }): Promise<StageNodeOutput>;
}

export interface KnowledgeIngestInput {
  projectId: string;
  sourceId: string;
  sourceVersion: string;
  episodeIds: string[];
  embeddingProfile: string;
}

export interface EpisodeParsedSummary {
  episodeId: string;
  chunkCount: number;
  factCount: number;
}

export interface KnowledgeIngestActivities {
  parseAndEmbedEpisode(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
    embeddingProfile: string;
  }): Promise<EpisodeParsedSummary>;
  commitKnowledgeCandidate(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    embeddingProfile?: string;
    summaries: EpisodeParsedSummary[];
  }): Promise<{committed: boolean}>;
}

export interface SessionPlanDispatch {
  runId: string;
  projectId: string;
  planId: string;
  version: number;
  nodes: Array<{
    id: string;
    after: string[];
    readOnly: boolean;
    digest: string;
  }>;
}
export type StepDispatch = Omit<SessionPlanDispatch, 'nodes'> & {
  node: SessionPlanDispatch['nodes'][number];
};
export type DispatchState =
  'completed' | 'skipped' | 'waiting_approval' | 'failed';
export interface PlanDispatchActivities {
  dispatchSessionStep(input: StepDispatch): Promise<DispatchState>;
}
export type StartSessionPlan = (input: SessionPlanDispatch) => Promise<{
  result(): Promise<DispatchState>;
  cancel(): Promise<unknown>;
}>;
