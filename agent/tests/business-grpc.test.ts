import {describe, expect, it} from '@jest/globals';
import {buildBusinessGrpcMetadata} from '../src/infrastructure/go-business/business-grpc.client.js';
import {runWithTraceContext} from '../src/infrastructure/observability/trace-context.store.js';

describe('GoBusiness gRPC metadata', () => {
  it('builds AgentBusiness gRPC metadata with auth, audience, and AsyncLocalStorage traceparent', () => {
    const traceparent =
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const meta = runWithTraceContext({traceparent}, () =>
      buildBusinessGrpcMetadata('business-token-secret-32-chars-minimum'),
    );
    expect(meta.get('authorization')).toEqual([
      'Bearer business-token-secret-32-chars-minimum',
    ]);
    expect(meta.get('x-agent-audience')).toEqual(['agent-business']);
    expect(meta.get('traceparent')).toEqual([traceparent]);
  });
});
