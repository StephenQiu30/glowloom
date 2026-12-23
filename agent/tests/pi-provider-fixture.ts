import type {DefaultStreamFactory} from '../src/modules/pi/pi-team.service.js';
import {
  buildPiModelForCandidate,
  streamPiProvider,
} from '../src/modules/gateway/pi-ai-model.adapter.js';

// Test-only transport for local HTTP fixtures. A production Pi team must go
// through the dispatch ledger, even for a non-streaming response.
export function fixtureProvider(config: {
  businessOrigin: string;
  businessToken: string;
  defaultModel: string;
}): DefaultStreamFactory {
  return (identity, options, {stepMs}) => {
    const descriptor = buildPiModelForCandidate({
      channelId: 'fixture',
      providerId: 'fixture',
      protocol: 'openai-compatible',
      baseUrl: config.businessOrigin + '/api/ai',
      upstreamModelId: options?.modelKey ?? config.defaultModel,
      apiKey: config.businessToken,
      credentialVersion: 'fixture',
      purchaseRevision: '0',
      priority: 1,
      quotaGroupId: 'fixture',
      maxConcurrency: 1,
      rpmLimit: 0,
      allowPrivateNetwork: true,
    });
    return {
      descriptor,
      streamFn: (model, transcript, opts) =>
        streamPiProvider(model, transcript, {
          ...opts,
          apiKey: config.businessToken,
          maxRetries: 0,
          timeoutMs: stepMs,
          headers: {
            'X-Agent-Audience': 'agent-business',
            'X-Glowloom-Run-Id': identity.runId ?? '',
          },
        }),
    };
  };
}
