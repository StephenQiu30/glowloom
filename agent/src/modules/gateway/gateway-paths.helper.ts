export const agentPaths = new Set([
  '/internal/gateway/text',
  '/internal/gateway/text/stream',
]);
export const executionPaths = [
  ...agentPaths,
  '/internal/gateway/media',
  '/internal/gateway/embeddings',
  '/v1/chat/completions',
];
