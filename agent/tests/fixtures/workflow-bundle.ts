import { fileURLToPath } from 'node:url';

// Exercise the same compiled workflows that the deployed worker loads.
export const workflowBundle = {
  codePath: fileURLToPath(
    new URL(
      '../../dist/src/modules/orchestration/temporal/workflows.cjs',
      import.meta.url,
    ),
  ),
};
