import {describe, expect, it} from '@jest/globals';
import {
  buildBusinessHttpHeaders,
  BusinessHttpClient,
  BusinessHttpError,
} from '../src/infrastructure/go-business/business-http.client.js';
import {runWithTraceContext} from '../src/infrastructure/observability/trace-context.store.js';

describe('GoBusiness HTTP client', () => {
  it('builds AgentBusiness HTTP headers with auth, audience, and AsyncLocalStorage traceparent', () => {
    const traceparent =
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const headers = runWithTraceContext({traceparent}, () =>
      buildBusinessHttpHeaders('business-token-secret-32-chars-minimum'),
    );
    expect(headers['Authorization']).toBe(
      'Bearer business-token-secret-32-chars-minimum',
    );
    expect(headers['X-Agent-Audience']).toBe('agent-business');
    expect(headers['traceparent']).toBe(traceparent);
  });

  it('calls /internal/agent-business/gateway/dispatch-plans and surfaces structured 403 errors', async () => {
    const calls: Array<{url: string; method?: string; headers?: HeadersInit}> =
      [];
    const client = new BusinessHttpClient(
      'http://backend:8080/',
      'b'.repeat(32),
      5_000,
      async (url, init) => {
        calls.push({
          url: String(url),
          ...(init?.method ? {method: init.method} : {}),
          ...(init?.headers ? {headers: init.headers} : {}),
        });
        return new Response(JSON.stringify({code: 'gateway_forbidden'}), {
          status: 403,
          headers: {'Content-Type': 'application/json'},
        });
      },
    );

    await expect(
      client.resolveDispatchPlan({
        identity: {actor_id: 'a', org_id: 'o', scope_id: 's', project_id: 'p'},
        dispatch_id: 'd',
        request_id: 'r',
        idempotency_key: 'k',
        input_hash: 'h',
        model_key: 'm',
        capability: 'text',
        run_id: 'run',
      }),
    ).rejects.toMatchObject({
      name: 'BusinessHttpError',
      status: 403,
      problemCode: 'gateway_forbidden',
    } satisfies Partial<BusinessHttpError>);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'http://backend:8080/internal/agent-business/gateway/dispatch-plans',
    );
    expect(calls[0]?.method).toBe('POST');
  });
});
