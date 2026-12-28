import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';

/**
 * Dynamic CLI for running database-backed Eval Suites via Agent Governance API
 * (Design 58 §4.3 — zero static JSON files, zero hardcoded thresholds).
 *
 * Usage:
 *   AGENT_INTERNAL_URL=http://127.0.0.1:4401 \
 *   AGENT_SERVICE_TOKEN=... \
 *   pnpm eval:run --suite <slug>
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const suiteIdx = args.indexOf('--suite');
  const suite = suiteIdx >= 0 ? args[suiteIdx + 1]?.trim() : undefined;
  if (!suite || !/^[a-z0-9-]{2,80}$/.test(suite)) {
    process.stderr.write('Usage: eval.cli.ts --suite <suite-slug>\n');
    process.exit(2);
  }
  const baseUrl = (
    process.env.AGENT_INTERNAL_URL ?? 'http://127.0.0.1:4401'
  ).replace(/\/$/, '');
  const token = process.env.AGENT_SERVICE_TOKEN ?? '';
  if (!token) {
    process.stderr.write('AGENT_SERVICE_TOKEN is required\n');
    process.exit(2);
  }
  const client = new HttpClientService();
  try {
    const body = await client.requestJson<{
      id?: string;
      status?: string;
      summaryMetrics?: Record<string, number>;
      gateResult?: {passed?: boolean; checks?: unknown[]};
      message?: string;
    }>({
      method: 'POST',
      url: `${baseUrl}/internal/admin/governance/evals/suites/${encodeURIComponent(suite)}/run`,
      headers: {authorization: `Bearer ${token}`},
      body: {triggerSource: 'ci_api'},
      timeoutMs: AGENT_RUNTIME_DEFAULTS.evalCliTimeoutMs,
    });
    process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
    if (!body || body.status !== 'passed' || body.gateResult?.passed !== true) {
      process.exit(1);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}

void main();
