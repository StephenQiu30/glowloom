import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { getTraceContext } from '../observability/trace-context.store.js';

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
  ListProjectSkills(
    request: { identity?: { project_id?: string }; entry?: string },
    metadata: grpc.Metadata,
    options: grpc.CallOptions,
    callback: (
      err: grpc.ServiceError | null,
      response?: { skills?: RawProjectSkillEntry[] },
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
    private readonly timeoutMs = 3_000,
  ) {
    const pkgDef = protoLoader.loadSync(resolveProtoPath(), {
      keepCase: true,
      longs: String,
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
          ) => RawBusinessClient;
        };
      };
    };
    this.client = new loaded.glowloom.agent.AgentBusiness(
      target,
      grpc.credentials.createInsecure(),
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

  close(): void {
    this.client.close();
  }
}
