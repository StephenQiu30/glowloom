import {describe, it, expect} from '@jest/globals';
import {setTimeout as delay} from 'node:timers/promises';
import {
  GatewayCircuitOpen,
  GatewayCircuitService,
} from '@/modules/gateway/gateway-circuit.service.js';
import {classifyFailure} from '@/modules/gateway/gateway-failure.adapter.js';
const options = {
  minimumSamples: 2,
  errorPercent: 50,
  resetMs: 75,
  windowMs: 5000,
};
const origin = 'https://one.example.invalid/api';
const operation = 'text:openai-compatible';
describe('Opossum protected upstream transport', () => {
  it('opens only the failing endpoint, allows one local probe and waits for its response body before closing', async () => {
    const service = new GatewayCircuitService(options);
    let hits = 0;
    const gate = Promise.withResolvers<Response>();
    const send = service.protect(origin, operation, async () => {
      hits++;
      return hits < 3 ? new Response('bad', {status: 503}) : gate.promise;
    });
    try {
      for (let i = 0; i < 2; i++) expect((await send(origin)).status).toBe(503);
      expect(service.isOpen(origin, operation)).toBe(true);
      await expect(send(origin)).rejects.toBeInstanceOf(GatewayCircuitOpen);
      expect(hits).toBe(2);
      const other = service.protect(
        'https://two.example.invalid/api',
        operation,
        async () => new Response('ok'),
      );
      expect(
        await (await other('https://two.example.invalid/api')).text(),
      ).toBe('ok');
      expect(service.isOpen(origin, 'media:video:lookup')).toBe(false);
      await delay(110);
      const probe = send(origin);
      const competing = send(origin);
      await expect(competing).rejects.toBeInstanceOf(GatewayCircuitOpen);
      expect(hits).toBe(3);
      let finish!: () => void;
      gate.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              finish = () => controller.close();
            },
          }),
        ),
      );
      const body = await probe;
      expect(service.snapshot()[0]?.state).toBe('half_open');
      finish();
      await body.text();
      await delay(0);
      expect(service.snapshot()[0]?.state).toBe('closed');
      expect(JSON.stringify(service.snapshot())).not.toContain(
        'example.invalid',
      );
    } finally {
      service.onModuleDestroy();
    }
  });
  it('isolates a truncated stream without inventing a pre-send proof', async () => {
    const service = new GatewayCircuitService({...options, minimumSamples: 1});
    try {
      const send = service.protect(
        origin,
        operation,
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error('truncated'));
              },
            }),
          ),
      );
      const resp = await send(origin);
      expect(resp.status).toBe(200);
      await expect(resp.text()).rejects.toThrow('truncated');
      await delay(0);
      expect(service.isOpen(origin, operation)).toBe(true);
      expect(classifyFailure(new Error('truncated')).definitelyPreSend).toBe(
        false,
      );
      expect(classifyFailure(new GatewayCircuitOpen())).toMatchObject({
        definitelyPreSend: true,
        errorCode: 'gateway_circuit_open',
      });
    } finally {
      service.onModuleDestroy();
    }
  });
  it('accepts a client ending its stream after the terminal event without aborting the original request signal', async () => {
    const service = new GatewayCircuitService({...options, minimumSamples: 1});
    let cancelled = 0;
    const send = service.protect(
      origin,
      operation,
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('data: [DONE]\\n\\n'),
              );
            },
            cancel() {
              cancelled++;
            },
          }),
        ),
    );
    try {
      const response = await send(origin);
      const reader = response.body!.getReader();
      expect((await reader.read()).value).toBeDefined();
      await reader.cancel('terminal event');
      await delay(0);
      expect(cancelled).toBe(1);
      expect(service.snapshot()[0]?.failures).toBe(0);
      expect(service.isOpen(origin, operation)).toBe(false);
    } finally {
      service.onModuleDestroy();
    }
  });
  it('does not isolate an endpoint for a rejected key, a shared quota, or caller cancellation', async () => {
    const service = new GatewayCircuitService({...options, minimumSamples: 1});
    try {
      for (const code of [401, 403, 429]) {
        const send = service.protect(
          origin,
          operation,
          async () => new Response(null, {status: code}),
        );
        expect((await send(origin)).status).toBe(code);
      }
      const cancelled = service.protect(origin, operation, async () => {
        throw new DOMException('stop', 'AbortError');
      });
      await expect(
        cancelled(origin, {signal: AbortSignal.abort()}),
      ).rejects.toThrow('stop');
      expect(service.isOpen(origin, operation)).toBe(false);
      expect(service.snapshot()[0]?.failures).toBe(0);
    } finally {
      service.onModuleDestroy();
    }
  });
});
