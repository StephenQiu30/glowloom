import {randomUUID} from 'node:crypto';

// Stable only within this executor process. Never infer a historic decision's
// owner from the instance that happens to answer a diagnostics query.
export const gatewayInstance = randomUUID();
