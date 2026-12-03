import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { bundleWorkflowCode } from '@temporalio/worker';

const { code } = await bundleWorkflowCode({
  workflowsPath: fileURLToPath(
    new URL('./workflows/session-run.workflow.js', import.meta.url),
  ),
});
await writeFile(new URL('./workflows.cjs', import.meta.url), code);
