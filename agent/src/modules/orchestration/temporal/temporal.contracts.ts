export const stageDagWorkflowType = 'stageDagWorkflow';
export const stageApprovalSignalName = 'stageApprovalDecision';
export const knowledgeIngestWorkflowType = 'knowledgeIngestWorkflow';

export interface FrozenDagNode {
  id: string;
  title: string;
  skill: string;
  after: string[];
  requiresApproval?: boolean;
}

export interface StageDagInput {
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
  }): Promise<{ committed: boolean }>;
}
