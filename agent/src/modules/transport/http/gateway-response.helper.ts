import type {FastifyReply} from 'fastify';

// A parsed request body may already have closed. Only a premature response
// close means the client went away while we were serving this request.
export function responseAbortSignal(reply: FastifyReply): AbortSignal {
  const {raw} = reply;
  if (raw.destroyed && !raw.writableFinished) return AbortSignal.abort();
  const controller = new AbortController();
  raw.once('close', () => {
    if (!raw.writableFinished) controller.abort();
  });
  return controller.signal;
}
