import {createHash} from 'node:crypto';
import type {Langfuse} from 'langfuse';

export function opaqueId(...parts: string[]) {
  return createHash('sha256')
    .update(JSON.stringify(['agent', ...parts]))
    .digest('hex')
    .slice(0, 32);
}

const measurements = new Set([
  'l1Summaries',
  'l2Preferences',
  'l2CrossSession',
  'version',
  'retryCount',
  'durationMs',
  'ok',
  'remote',
  'evidenceCount',
  'memoryUpdateCount',
  'hasCanvasScene',
  'planStepCount',
  'replanCount',
  'criticAdjusted',
]);
const status = new Set([
  'completed',
  'failed',
  'cancelled',
  'skipped',
  'running',
  'read',
  'write',
  'billable',
]);
export function projectMeasurements(raw: unknown) {
  const output: Record<string, string | boolean | number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return output;
  for (const [key, value] of Object.entries(raw)) {
    if (
      measurements.has(key) &&
      (typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)))
    )
      output[key] = value;
    if (
      (key === 'effect' || key === 'status') &&
      typeof value === 'string' &&
      status.has(value)
    )
      output[key] = value;
  }
  return output;
}
export type SuiteObservation = {
  datasetId: string;
  runId: string;
  passed: boolean;
  average: number;
  results: ReadonlyArray<{
    caseId: string;
    caseVersion: number;
    passed: boolean;
    overallScore: number;
  }>;
};

// Only anonymous identifiers, versions and scores are exported. No labels,
// excerpts, grading rationale, candidate output or raw identifiers leave the service.
export async function recordDatasetRun(
  client: Langfuse,
  event: SuiteObservation,
) {
  const name = 'agent-' + opaqueId('dataset', event.datasetId);
  const runName = opaqueId('evaluation', event.runId);
  await client.createDataset({name});
  for (const item of event.results) {
    const id = opaqueId(
      'sample',
      event.datasetId,
      item.caseId,
      String(item.caseVersion),
    );
    const traceId = opaqueId('trial', runName, id);
    await client.createDatasetItem({
      id,
      datasetName: name,
      input: {version: item.caseVersion},
    });
    client.trace({
      id: traceId,
      name: 'eval.case',
      output: {passed: item.passed},
    });
    client.score({
      id: opaqueId(traceId, 'score'),
      traceId,
      name: 'eval.score',
      value: item.overallScore,
    });
    await client.createDatasetRunItem({
      datasetItemId: id,
      runName,
      traceId,
      metadata: {passed: event.passed, average: event.average},
    });
  }
}
