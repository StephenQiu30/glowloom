import {it, expect} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {gunzipSync} from 'node:zlib';
import {PromptRegistry} from '../src/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';

it('sends only numeric signals and opaque run references to an isolated telemetry listener', async () => {
  const bodies: string[] = [];
  const paths: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    bodies.push(
      (req.headers['content-encoding'] === 'gzip'
        ? gunzipSync(bytes)
        : bytes
      ).toString(),
    );
    paths.push(req.url ?? '');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({successes: [], errors: []}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no listener');
    const registry = new PromptRegistry(
      {
        baseUrl: 'http://127.0.0.1:' + addr.port,
        publicKey: 'pk-lf-test-fixture',
        secretKey: 'sk-lf-test-fixture',
      },
      createAgentLogger('error'),
    );
    const privateText = 'not-for-observability',
      runId = randomUUID(),
      datasetId = randomUUID(),
      caseId = randomUUID();
    const t = registry.startRunTrace({runId});
    t.recordSpan('tool.' + privateText, {
      input: privateText,
      output: {model: privateText},
      metadata: {
        status: privateText,
        planId: privateText,
        ok: true,
        durationMs: 21,
      },
    });
    t.recordScore?.('evidence_hit_count', 5, privateText);
    t.recordScore?.(privateText, 123);
    t.finish({status: 'completed', userGoal: privateText});
    for (const name of [
      'interaction.requested',
      'run.completed',
      'run.failed',
      'run.cancelled',
    ])
      registry.recordOutcome(randomUUID(), name);
    registry.recordEvaluation({
      datasetId,
      runId,
      passed: false,
      average: 0.7,
      results: [{caseId, caseVersion: 2, passed: false, overallScore: 0.7}],
    });
    await registry.shutdown();
    const all = bodies.join('\n');
    for (const raw of [
      runId,
      datasetId,
      caseId,
      privateText,
      'interaction.requested',
    ])
      expect(all).not.toContain(raw);
    for (const metric of [
      'evidence_hit_count',
      'run.completed',
      'durationMs',
      'eval.score',
      'failed',
      'cancelled',
    ])
      expect(all).toContain(metric);
    for (const p of [
      'datasets',
      'dataset-items',
      'dataset-run-items',
      'ingestion',
    ])
      expect(paths).toContain('/api/public/' + p);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 15000);
