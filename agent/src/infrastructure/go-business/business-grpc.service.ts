import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import type {
  CallReceiptResponse,
  DirectCreationRequest,
  DirectCreationResponse,
  ExecuteBusinessToolRequest,
  ProjectEvidenceIndexContextRequest,
  ProjectEvidenceIndexContextResponse,
  ProjectEvidenceEmbeddingPlanRequest,
  ProjectEvidenceEmbeddingSettleRequest,
  ProjectEvidenceIndexLease,
  ProjectEvidenceIndexPage,
  CommitProjectEvidenceIndexPageRequest,
  ProjectEvidenceIndexPageResult,
  ValidateProjectEvidenceCandidatesRequest,
  ValidateProjectEvidenceCandidatesResponse,
  ResolveDispatchPlanRequest,
  ResolveDispatchPlanResponse,
  SettleDispatchRequest,
  SettleDispatchResponse,
} from '../../generated/proto/glowloom/agent/runtime.js';
import { getTraceContext } from '../observability/trace-context.store.js';

export const maxGrpcMessageBytes = 8 * 1024 * 1024;

export interface BusinessGrpcSkillRecord {
  name: string;
  sourceKind:
    'builtin' | 'mounted' | 'marketplace' | 'team' | 'project' | 'private';
  body: string;
  resources: Record<string, string>;
}

const VALID_SOURCE_KINDS = new Set<BusinessGrpcSkillRecord['sourceKind']>([
  'builtin',
  'mounted',
  'marketplace',
  'team',
  'project',
  'private',
]);

function resolveProtoPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../../../proto/runtime.proto'),
    path.resolve(currentDir, '../../../proto/runtime.proto'),
    path.resolve(
      currentDir,
      '../../../../../backend/api/proto/glowloom/agent/runtime.proto',
    ),
    path.resolve(
      currentDir,
      '../../../../backend/api/proto/glowloom/agent/runtime.proto',
    ),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error('AGENT_PROTO_NOT_FOUND');
  }
  return found;
}

/**
 * Builds authenticated gRPC metadata for outbound `AgentBusiness` calls
 * with automatic W3C `traceparent` propagation from AsyncLocalStorage.
 */
export function buildBusinessGrpcMetadata(
  businessToken: string,
  extra?: Record<string, string>,
): grpc.Metadata {
  const metadata = new grpc.Metadata();
  metadata.set('authorization', `Bearer ${businessToken}`);
  metadata.set('x-agent-audience', 'agent-business');
  const traceparent = getTraceContext()?.traceparent;
  if (traceparent) {
    metadata.set('traceparent', traceparent);
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      metadata.set(k, v);
    }
  }
  return metadata;
}

interface RawProjectSkillEntry {
  name?: string;
  source_kind?: string;
  body?: string;
  resources?: Record<string, Buffer | Uint8Array | string>;
}

interface RawBusinessClient extends grpc.Client {
  ExecuteDirectCreation(
    request: DirectCreationRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: DirectCreationResponse,
    ) => void,
  ): grpc.ClientUnaryCall;
  ListProjectSkills(
    request: { identity?: { project_id?: string }; entry?: string },
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: { skills?: RawProjectSkillEntry[] },
    ) => void,
  ): void;
  GetProjectEvidenceIndexContext(
    request: ProjectEvidenceIndexContextRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: ProjectEvidenceIndexContextResponse,
    ) => void,
  ): void;
  PrepareProjectEvidenceIndexPage(
    request: ProjectEvidenceIndexLease,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: ProjectEvidenceIndexPage,
    ) => void,
  ): void;
  CommitProjectEvidenceIndexPage(
    request: CommitProjectEvidenceIndexPageRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: ProjectEvidenceIndexPageResult,
    ) => void,
  ): void;
  ValidateProjectEvidenceCandidates(
    request: ValidateProjectEvidenceCandidatesRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      error: grpc.ServiceError | null,
      response?: ValidateProjectEvidenceCandidatesResponse,
    ) => void,
  ): void;
  ResolveDispatchPlan(
    request: ResolveDispatchPlanRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: ResolveDispatchPlanResponse,
    ) => void,
  ): void;
  SettleDispatch(
    request: SettleDispatchRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: SettleDispatchResponse,
    ) => void,
  ): void;
  ExecuteBusinessTool(
    request: ExecuteBusinessToolRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: CallReceiptResponse,
    ) => void,
  ): void;
  ResolveProjectEvidenceEmbeddingPlan(
    request: ProjectEvidenceEmbeddingPlanRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: ResolveDispatchPlanResponse,
    ) => void,
  ): void;
  SettleProjectEvidenceEmbedding(
    request: ProjectEvidenceEmbeddingSettleRequest,
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: SettleDispatchResponse,
    ) => void,
  ): void;
}

/**
 * Typed outbound gRPC client for Go's `glowloom.agent.AgentBusiness` service.
 */
export class BusinessGrpcClient {
  private readonly client: RawBusinessClient;

  constructor(
    target: string,
    private readonly businessToken: string,
    private readonly timeoutMs = 5_000,
  ) {
    const pkgDef = protoLoader.loadSync(resolveProtoPath(), {
      keepCase: true,
      longs: Number,
      enums: String,
      defaults: false,
      oneofs: true,
    });
    const loaded = grpc.loadPackageDefinition(pkgDef) as unknown as {
      glowloom: {
        agent: {
          AgentBusiness: new (
            address: string,
            credentials: grpc.ChannelCredentials,
            options: grpc.ChannelOptions,
          ) => RawBusinessClient;
        };
      };
    };
    this.client = new loaded.glowloom.agent.AgentBusiness(
      target,
      grpc.credentials.createInsecure(),
      {
        'grpc.max_receive_message_length': maxGrpcMessageBytes,
        'grpc.max_send_message_length': maxGrpcMessageBytes,
      },
    );
  }

  listProjectSkills(
    projectId?: string,
    entry?: string,
  ): Promise<BusinessGrpcSkillRecord[]> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.ListProjectSkills(
        {
          ...(projectId ? { identity: { project_id: projectId } } : {}),
          ...(entry ? { entry } : {}),
        },
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          const records: BusinessGrpcSkillRecord[] = [];
          for (const item of response?.skills ?? []) {
            if (!item.name || !item.body) continue;
            const kind = VALID_SOURCE_KINDS.has(
              item.source_kind as BusinessGrpcSkillRecord['sourceKind'],
            )
              ? (item.source_kind as BusinessGrpcSkillRecord['sourceKind'])
              : 'builtin';
            const resources: Record<string, string> = {};
            for (const [relPath, raw] of Object.entries(item.resources ?? {})) {
              if (typeof raw === 'string') {
                resources[relPath] = raw;
              } else {
                resources[relPath] = Buffer.from(raw).toString('base64');
              }
            }
            records.push({
              name: item.name,
              sourceKind: kind,
              body: item.body,
              resources,
            });
          }
          resolve(records);
        },
      );
    });
  }

  validateProjectEvidenceCandidates(
    request: ValidateProjectEvidenceCandidatesRequest,
  ): Promise<ValidateProjectEvidenceCandidatesResponse> {
    return new Promise((resolve, reject) => {
      this.client.ValidateProjectEvidenceCandidates(
        request,
        buildBusinessGrpcMetadata(this.businessToken),
        { deadline: Date.now() + this.timeoutMs },
        (error, response) => {
          if (error) reject(error);
          else if (!response)
            reject(new Error('Missing project evidence candidates response'));
          else resolve(response);
        },
      );
    });
  }

  resolveDispatchPlan(
    request: ResolveDispatchPlanRequest,
  ): Promise<ResolveDispatchPlanResponse> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.ResolveDispatchPlan(
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(
            response ?? {
              model_release_id: '',
              freeze_id: '',
              candidates: [],
              deadline_ms: 0,
              embedding_dimensions: 0,
              max_input_tokens: 0,
              max_output_tokens: 0,
              embedding_instruction: '',
              project_attempt_id: '',
              project_state: '',
              settled_vector: [],
            },
          );
        },
      );
    });
  }

  settleDispatch(
    request: SettleDispatchRequest,
  ): Promise<SettleDispatchResponse> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.SettleDispatch(
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(
            response ?? {
              settlement_status: 'reconciliation_required',
              receipt_id: '',
            },
          );
        },
      );
    });
  }

  getProjectEvidenceIndexContext(
    request: ProjectEvidenceIndexContextRequest,
  ): Promise<ProjectEvidenceIndexContextResponse> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.GetProjectEvidenceIndexContext(
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(
            response ?? {
              agent_index_ready: false,
              generation: '',
              model_release_id: '',
              model_key: '',
              profile: '',
              embedding_dimensions: 0,
            },
          );
        },
      );
    });
  }

  prepareProjectEvidenceIndexPage(
    request: ProjectEvidenceIndexLease,
  ): Promise<ProjectEvidenceIndexPage> {
    return new Promise((resolve, reject) => {
      this.client.PrepareProjectEvidenceIndexPage(
        request,
        buildBusinessGrpcMetadata(this.businessToken),
        { deadline: Date.now() + this.timeoutMs },
        (error, response) => {
          if (error) reject(error);
          else if (!response)
            reject(new Error('Missing project evidence shadow response'));
          else resolve(response);
        },
      );
    });
  }

  commitProjectEvidenceIndexPage(
    request: CommitProjectEvidenceIndexPageRequest,
  ): Promise<ProjectEvidenceIndexPageResult> {
    return new Promise((resolve, reject) => {
      this.client.CommitProjectEvidenceIndexPage(
        request,
        buildBusinessGrpcMetadata(this.businessToken),
        { deadline: Date.now() + this.timeoutMs },
        (error, response) => {
          if (error) reject(error);
          else if (!response)
            reject(new Error('Missing project evidence shadow response'));
          else resolve(response);
        },
      );
    });
  }

  resolveProjectEvidenceEmbeddingPlan(
    request: ProjectEvidenceEmbeddingPlanRequest,
  ): Promise<ResolveDispatchPlanResponse> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.ResolveProjectEvidenceEmbeddingPlan(
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(
            response ?? {
              model_release_id: '',
              freeze_id: '',
              candidates: [],
              deadline_ms: 0,
              embedding_dimensions: 0,
              max_input_tokens: 0,
              max_output_tokens: 0,
              embedding_instruction: '',
              project_attempt_id: '',
              project_state: '',
              settled_vector: [],
            },
          );
        },
      );
    });
  }

  settleProjectEvidenceEmbedding(
    request: ProjectEvidenceEmbeddingSettleRequest,
  ): Promise<SettleDispatchResponse> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.SettleProjectEvidenceEmbedding(
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(
            response ?? {
              settlement_status: 'reconciliation_required',
              receipt_id: '',
            },
          );
        },
      );
    });
  }

  executeBusinessTool(
    request: ExecuteBusinessToolRequest,
  ): Promise<CallReceiptResponse> {
    return new Promise((resolve, reject) => {
      const metadata = buildBusinessGrpcMetadata(this.businessToken);
      const deadline = new Date(Date.now() + this.timeoutMs);
      this.client.ExecuteBusinessTool(
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (err) {
            reject(err);
            return;
          }
          resolve(
            response ?? {
              found: false,
              root_run_id: request.grant?.root_run_id ?? '',
              submission_id: request.grant?.submission_id ?? '',
              name: request.tool_name,
              kind: 'business_tool',
              status: 'failed',
              result_json: Buffer.alloc(0),
            },
          );
        },
      );
    });
  }

  executeDirectCreation(
    request: DirectCreationRequest,
    signal: AbortSignal,
  ): Promise<DirectCreationResponse> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const call = this.client.ExecuteDirectCreation(
        request,
        buildBusinessGrpcMetadata(this.businessToken),
        { deadline: new Date(Date.now() + 25_000) },
        (err, response) => {
          signal.removeEventListener('abort', cancel);
          if (err || !response) {
            reject(err ?? new Error('Missing direct creation response'));
            return;
          }
          resolve(response);
        },
      );
      const cancel = () => call.cancel();
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }

  close(): void {
    this.client.close();
  }
}
