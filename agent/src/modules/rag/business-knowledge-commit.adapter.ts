import { createHash } from 'node:crypto';
import type { BusinessGrpcClient } from '../../infrastructure/go-business/business-grpc.service.js';
import type {
  EpisodeSourceDocument,
  KnowledgeCommitBridge,
  KnowledgeCommitPayload,
} from './knowledge-ingest-activity.service.js';

/**
 * Go Control Plane bridge for `KnowledgeIngestActivityService` (`knowledgeIngestWorkflow`).
 * Reads authorized episode text and commits structured knowledge candidates through
 * `BusinessGrpcClient.executeBusinessTool` without direct Go DB access.
 */
export class BusinessKnowledgeCommitBridge implements KnowledgeCommitBridge {
  constructor(private readonly businessGrpc: BusinessGrpcClient) {}

  async loadEpisodeSource(input: {
    projectId: string;
    sourceId: string;
    sourceVersion: string;
    episodeId: string;
  }): Promise<EpisodeSourceDocument> {
    const payload = {
      project_id: input.projectId,
      episode_id: input.episodeId,
      version_id: input.sourceVersion,
      source_id: input.sourceId,
    };
    const inputBytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const inputHash = createHash('sha256').update(inputBytes).digest('hex');
    const receipt = await this.businessGrpc.executeBusinessTool({
      tool_name: 'script_excerpt_read',
      grant: {
        root_run_id: input.sourceId,
        submission_id: input.sourceVersion,
        grant_id: input.projectId,
        authorization_revision: 1,
        owner_epoch: 1,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      call: {
        task_id: `knowledge-load:${input.episodeId}`,
        checkpoint_id: input.sourceVersion,
        attempt: 1,
        call_id: `load:${inputHash.slice(0, 24)}`,
        contract_version: 'v1',
        input_hash: inputHash,
      },
      input_json: inputBytes,
      max_micros: 0,
    });

    let text = '';
    if (receipt.result_json && receipt.result_json.length > 0) {
      try {
        const parsed = JSON.parse(
          Buffer.from(receipt.result_json).toString('utf8'),
        ) as Record<string, unknown>;
        if (typeof parsed.text === 'string') {
          text = parsed.text;
        } else if (typeof parsed.content === 'string') {
          text = parsed.content;
        } else if (typeof parsed.excerpt === 'string') {
          text = parsed.excerpt;
        }
      } catch {
        text = Buffer.from(receipt.result_json).toString('utf8');
      }
    }

    return {
      projectId: input.projectId,
      sourceId: input.sourceId,
      sourceVersion: input.sourceVersion,
      episodeId: input.episodeId,
      text,
    };
  }

  async commitCandidate(
    payload: KnowledgeCommitPayload,
  ): Promise<{ committed: boolean }> {
    const inputBytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const inputHash = createHash('sha256').update(inputBytes).digest('hex');
    const receipt = await this.businessGrpc.executeBusinessTool({
      tool_name: 'knowledge_candidate_commit',
      grant: {
        root_run_id: payload.sourceId,
        submission_id: payload.sourceVersion,
        grant_id: payload.projectId,
        authorization_revision: 1,
        owner_epoch: 1,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      call: {
        task_id: `knowledge-commit:${payload.sourceId}`,
        checkpoint_id: payload.sourceVersion,
        attempt: 1,
        call_id: `commit:${payload.idempotencyKey.slice(0, 24)}`,
        contract_version: payload.parserVersion,
        input_hash: inputHash,
      },
      input_json: inputBytes,
      max_micros: 0,
    });
    return {
      committed: receipt.status === 'completed' || receipt.status === 'ok',
    };
  }
}
