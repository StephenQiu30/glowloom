import { proxyActivities } from '@temporalio/workflow';
import type {
  EpisodeParsedSummary,
  KnowledgeIngestActivities,
  KnowledgeIngestInput,
} from '../temporal.contracts.js';

const ingestActivities = proxyActivities<KnowledgeIngestActivities>({
  startToCloseTimeout: '10 minutes',
  retry: { initialInterval: '2 seconds', maximumAttempts: 3 },
});

/**
 * Pure deterministic Temporal workflow for Agent Compute Plane knowledge ingestion:
 * fans out episode-level script parsing/chunking/embedding, then commits structured
 * candidates back to Go's authoritative Control Plane transaction.
 */
export async function knowledgeIngestWorkflow(
  input: KnowledgeIngestInput,
): Promise<{ committed: boolean; episodes: EpisodeParsedSummary[] }> {
  const summaries = await Promise.all(
    input.episodeIds.map((episodeId) =>
      ingestActivities.parseAndEmbedEpisode({
        projectId: input.projectId,
        sourceId: input.sourceId,
        sourceVersion: input.sourceVersion,
        episodeId,
        embeddingProfile: input.embeddingProfile,
      }),
    ),
  );

  const commit = await ingestActivities.commitKnowledgeCandidate({
    projectId: input.projectId,
    sourceId: input.sourceId,
    sourceVersion: input.sourceVersion,
    embeddingProfile: input.embeddingProfile,
    summaries,
  });

  return { committed: commit.committed, episodes: summaries };
}
