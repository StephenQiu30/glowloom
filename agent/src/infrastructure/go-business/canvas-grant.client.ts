import {z} from 'zod';
import type {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import type {BusinessClientConfig} from '@/infrastructure/go-business/business-client.config.js';

// The business credential never leaves the authority. Each authorized Canvas
// request obtains its own short-lived grant for this run.
export async function canvasGrantHeaders(
  http: HttpClientService,
  config: BusinessClientConfig,
  identity: {runId?: string; traceparent?: string},
  signal?: AbortSignal | null,
) {
  if (!identity.runId) throw new Error('Canvas requires an admitted run');
  const grant = await http.requestJson({
    method: 'POST',
    url: `${config.businessOrigin}/internal/agent-business/canvas-grants`,
    headers: {
      Authorization: `Bearer ${config.businessToken}`,
      'X-Agent-Audience': 'agent-business',
    },
    body: {run_id: identity.runId},
    schema: z.object({grant_id: z.uuid()}),
    ...(config.timeoutMs ? {timeoutMs: config.timeoutMs} : {}),
    ...(signal ? {signal} : {}),
  });
  if (!grant) throw new Error('Canvas grant was not issued');
  return {
    Authorization: `Bearer ${grant.grant_id}`,
    ...(identity.traceparent ? {traceparent: identity.traceparent} : {}),
  };
}
