import * as grpc from '@grpc/grpc-js';
import { getTraceContext } from '../observability/trace-context.store.js';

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
