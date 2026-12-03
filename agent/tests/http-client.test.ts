import { createServer } from 'node:http';
import { once } from 'node:events';
import { z } from 'zod';
import { describe, expect, it } from '@jest/globals';
import { HttpClientService } from '../src/infrastructure/http/http-client.service.js';
import { UpstreamHttpError } from '../src/infrastructure/http/http.errors.js';
import { runWithTraceContext } from '../src/infrastructure/observability/trace-context.store.js';

describe('Outbound HttpClientService (undici)', () => {
  it('propagates AsyncLocalStorage traceparent, validates JSON via Zod, and rejects redirects (SSRF guard)', async () => {
    let seenTraceparent: string | undefined;
    const server = createServer((req, res) => {
      if (req.url === '/ok') {
        seenTraceparent =
          typeof req.headers.traceparent === 'string'
            ? req.headers.traceparent
            : undefined;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, count: 3 }));
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: 'http://127.0.0.1/ok' });
        res.end();
        return;
      }
      if (req.url === '/missing') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(500).end('boom');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    const baseUrl =
      typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

    try {
      const client = new HttpClientService();
      const traceparent =
        '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
      const data = await runWithTraceContext({ traceparent }, () =>
        client.requestJson({
          url: `${baseUrl}/ok`,
          schema: z.object({ ok: z.boolean(), count: z.number().int() }),
        }),
      );
      expect(data).toEqual({ ok: true, count: 3 });
      expect(seenTraceparent).toBe(traceparent);

      const missing = await client.requestJson({
        url: `${baseUrl}/missing`,
        allowNotFound: true,
      });
      expect(missing).toBeUndefined();

      await expect(
        client.requestJson({ url: `${baseUrl}/redirect` }),
      ).rejects.toThrow();

      await expect(
        client.requestJson({ url: `${baseUrl}/fail` }),
      ).rejects.toBeInstanceOf(UpstreamHttpError);
    } finally {
      server.close();
    }
  });
});
