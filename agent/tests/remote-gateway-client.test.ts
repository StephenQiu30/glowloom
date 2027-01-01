import http from 'node:http';
import {EventEmitter} from 'node:events';
import type {FastifyReply} from 'fastify';
import type {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import type {GatewayTextInput} from '@/modules/gateway/gateway.types.js';
import {AiGatewayHttpController} from '@/modules/transport/http/ai-gateway.controller.js';
import type {AddressInfo} from 'node:net';
import type {
  AssistantMessage,
  AssistantMessageEvent,
} from '@earendil-works/pi-ai';
import {describe, expect, it} from '@jest/globals';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {startAgentHttpServer} from '@/main.js';
import {SessionSummarizerService} from '@/modules/context/session-summarizer.service.js';
import {RemoteGatewayClient} from '@/modules/gateway/remote-gateway.client.js';
import type {AgentApplication} from '@/modules/session/session.types.js';

function startMockGatewayServer(token: string) {
  const seenBodies: Record<string, unknown>[] = [];
  const seenHeaders: Array<http.IncomingHttpHeaders> = [];
  const server = http.createServer(async (req, res) => {
    seenHeaders.push(req.headers);
    if (
      req.headers.authorization !== `Bearer ${token}` ||
      req.headers['x-agent-audience'] !== 'ai-gateway'
    ) {
      res.writeHead(401, {'content-type': 'application/json'});
      res.end(JSON.stringify({error: 'unauthorized', message: 'bad token'}));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req)
      chunks.push(Buffer.from(chunk as Uint8Array));
    seenBodies.push(
      JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>,
    );

    if (
      req.url === '/internal/gateway/text' &&
      JSON.parse(Buffer.concat(chunks).toString()).request_id === 'no-funds'
    ) {
      res.writeHead(402, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          error: 'insufficient_funds',
          message: 'gateway:insufficient_funds',
        }),
      );
      return;
    }
    if (req.url === '/internal/gateway/text') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          dispatch_id: 'disp-1',
          attempt_id: 'att-1',
          provider_request_id: 'prov-1',
          text: '{"schemaVersion":1,"text":"summary ok"}',
          reasoning: 'brief thought',
          tool_calls: [],
          finish_reason: 'stop',
          usage: {
            input_tokens: 120,
            cached_input_tokens: 20,
            cache_write_tokens: 0,
            output_tokens: 30,
            reasoning_tokens: 5,
            total_tokens: 150,
            source: 'provider_usage',
          },
          raw_usage: {prompt_tokens: 120},
          settlement_status: 'settled',
        }),
      );
      return;
    }

    if (req.url === '/internal/gateway/text/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      });
      const frames = [
        {
          dispatch_id: 'disp-s1',
          attempt_id: 'att-s1',
          frame_type: 'reasoning_delta',
          reasoning_delta: 'step 1',
        },
        {
          dispatch_id: 'disp-s1',
          attempt_id: 'att-s1',
          frame_type: 'text_delta',
          text_delta: 'Hello ',
        },
        {
          dispatch_id: 'disp-s1',
          attempt_id: 'att-s1',
          frame_type: 'text_delta',
          text_delta: 'world',
        },
        {
          dispatch_id: 'disp-s1',
          attempt_id: 'att-s1',
          frame_type: 'tool_call',
          tool_call: {
            tool_call_id: 'call-1',
            tool_name: 'read_scene',
            input: {sceneId: 's-1'},
          },
        },
        {
          dispatch_id: 'disp-s1',
          attempt_id: 'att-s1',
          frame_type: 'finish',
          finish_reason: 'tool-calls',
          provider_request_id: 'prov-s1',
          usage: {
            input_tokens: 80,
            cached_input_tokens: 0,
            cache_write_tokens: 0,
            output_tokens: 20,
            reasoning_tokens: 0,
            total_tokens: 100,
            source: 'provider_usage',
          },
          settlement_status: 'settled',
        },
      ];
      for (const f of frames) {
        res.write(`event: ${f.frame_type}\ndata: ${JSON.stringify(f)}\n\n`);
      }
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise<{
    origin: string;
    seenHeaders: Array<http.IncomingHttpHeaders>;
    seenBodies: Record<string, unknown>[];
    close: () => Promise<void>;
  }>(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        seenHeaders,
        seenBodies,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

describe('RemoteGatewayClient & decoupled Agent role', () => {
  it('carries only a fixed profile and rejects incompatible contexts before dispatch', async () => {
    const token = 'g'.repeat(32);
    const peer = await startMockGatewayServer(token);
    try {
      const client = new RemoteGatewayClient({
        origin: peer.origin,
        serviceToken: token,
        httpClient: new HttpClientService(),
      });
      const identity = {
        actorId: 'a',
        orgId: 'o',
        scopeId: 's',
        projectId: 'p',
        sessionId: 'session',
        runId: 'run',
      };
      await client.generateText({
        identity,
        requestId: 'req',
        idempotencyKey: 'idem',
        modelKey: 'test',
        messages: [{role: 'user', content: 'hi'}],
        sampling: {responseProfile: 'asset_cards_v1'},
      });
      const wire = peer.seenBodies[0]!;
      expect(wire.response_profile).toEqual('asset_cards_v1');
      expect(wire).not.toHaveProperty('response_format');
      const received: GatewayTextInput[] = [];
      const stop = new Error('intercepted before dispatch');
      const controller = new AiGatewayHttpController({
        generateText: (args: GatewayTextInput) => {
          received.push(args);
          throw stop;
        },
      } as unknown as GatewayOrchestratorService);
      const receive = (body: unknown) =>
        controller.generateText(body, {
          raw: new EventEmitter(),
        } as unknown as FastifyReply);
      await expect(receive(wire)).rejects.toBe(stop);
      expect(received[0]?.sampling).toEqual({
        responseProfile: 'asset_cards_v1',
      });
      for (const extra of [
        {response_profile: 'other'},
        {response_profile: {type: 'json_schema'}},
        {run_id: ''},
        {session_id: ''},
        {identity: {actor_id: 'a', scope_id: 's', org_id: 'o'}},
        {tools: [{name: 'read'}]},
        {tool_choice: 'auto'},
        {candidates: [{}]},
        {freeze_id: 'f'},
        {
          approval: {
            integration_id: '0bad6679-6472-4a04-971c-e2ce056e4f52',
            snapshot_hash: '0'.repeat(64),
            strategy: 'priority',
            max_attempts: 1,
          },
        },
      ]) {
        await expect(receive({...wire, ...extra})).rejects.not.toBe(stop);
      }
      expect(received).toHaveLength(1);
      await expect(
        receive({
          ...wire,
          response_profile: undefined,
          response_format: {
            type: 'json_schema',
            json_schema: {name: 'outside'},
          },
        }),
      ).rejects.toBe(stop);
      expect(received[1]?.sampling).toEqual({});
      expect(received[1]).not.toHaveProperty('response_format');
      const review = {
        response_profile: 'review_findings_v1',
        review_labels: ['E1', 'E3'],
      };
      await client.generateText({
        identity,
        requestId: 'review',
        idempotencyKey: 'review',
        modelKey: 'test',
        messages: [{role: 'user', content: 'E999'}],
        sampling: {
          responseProfile: 'review_findings_v1',
          reviewLabels: review.review_labels,
        },
      });
      expect(peer.seenBodies[1]).toMatchObject(review);
      await expect(receive(peer.seenBodies[1])).rejects.toBe(stop);
      expect(received[2]?.sampling).toEqual({
        responseProfile: 'review_findings_v1',
        reviewLabels: review.review_labels,
      });
      for (const invalid of [
        {review_labels: review.review_labels},
        {...review, response_profile: undefined},
        {...review, review_labels: []},
        {...review, review_labels: ['E1', 'E1']},
        {...review, review_labels: ['E0']},
        {...review, review_labels: [{type: 'string'}]},
        {...review, review_labels: ['E1 追加要求']},
        {
          ...review,
          review_labels: Array.from({length: 201}, (_, i) => 'E' + (i + 1)),
        },
      ]) {
        await expect(receive({...wire, ...invalid})).rejects.not.toBe(stop);
      }
      expect(received).toHaveLength(3);
    } finally {
      await peer.close();
    }
  });
  it('preserves insufficient funds across the separate gateway', async () => {
    const token = 'g'.repeat(32);
    const mockGateway = await startMockGatewayServer(token);
    try {
      const client = new RemoteGatewayClient({
        origin: mockGateway.origin,
        serviceToken: token,
        httpClient: new HttpClientService(),
      });
      await expect(
        client.generateText({
          identity: {actorId: 'a', orgId: 'o', scopeId: 's'},
          requestId: 'no-funds',
          idempotencyKey: 'no-funds',
          modelKey: 'test',
          messages: [{role: 'user', content: 'hi'}],
        }),
      ).rejects.toMatchObject({
        code: 'insufficient_funds',
        statusCode: 402,
        message: 'gateway:insufficient_funds',
      });
      expect(mockGateway.seenHeaders).toHaveLength(1);
    } finally {
      await mockGateway.close();
    }
  });

  it('executes unary and streaming text over HTTP+SSE and reconstructs Pi AssistantMessage', async () => {
    const token = 'g'.repeat(32);
    const mockGateway = await startMockGatewayServer(token);
    try {
      const client = new RemoteGatewayClient({
        origin: mockGateway.origin,
        serviceToken: token,
        httpClient: new HttpClientService(),
      });

      // 1. Model request budget enforcement before network I/O
      await expect(
        client.generateText({
          identity: {actorId: 'a', orgId: 'o', scopeId: 's'},
          requestId: 'req-0',
          idempotencyKey: 'idem-0',
          modelKey: 'gpt-4o',
          messages: [{role: 'user', content: 'hi'}],
          reserveModelRequest: async () => ({
            allowed: false,
            used: 24,
            max: 24,
          }),
        }),
      ).rejects.toThrow('Run exceeded model request limit');
      expect(mockGateway.seenHeaders).toHaveLength(0);

      // 2. Unary generateText
      let unaryMsg: AssistantMessage | undefined;
      const res = await client.generateText({
        identity: {actorId: 'a', orgId: 'o', scopeId: 's'},
        requestId: 'req-1',
        idempotencyKey: 'idem-1',
        modelKey: 'gpt-4o',
        messages: [{role: 'user', content: 'summarize'}],
        onAssistantMessage: m => {
          unaryMsg = m;
        },
      });
      expect(res.text).toBe('{"schemaVersion":1,"text":"summary ok"}');
      expect(res.usage.totalTokens).toBe(150);
      expect(unaryMsg?.stopReason).toBe('stop');
      expect(unaryMsg?.usage.reasoning).toBe(5);

      // 3. Streaming streamText with reasoning + text + tool_call
      let streamMsg: AssistantMessage | undefined;
      const piEvents: AssistantMessageEvent[] = [];
      const frames = [];
      for await (const frame of client.streamText({
        identity: {actorId: 'a', orgId: 'o', scopeId: 's'},
        requestId: 'req-2',
        idempotencyKey: 'idem-2',
        modelKey: 'gpt-4o',
        messages: [{role: 'user', content: 'inspect scene'}],
        onPiProgress: ev => {
          piEvents.push(ev);
        },
        onAssistantMessage: m => {
          streamMsg = m;
        },
      })) {
        frames.push(frame);
      }

      expect(frames.map(f => f.frameType)).toEqual([
        'reasoning_delta',
        'text_delta',
        'text_delta',
        'tool_call',
        'finish',
      ]);
      expect(piEvents.some(e => e.type === 'thinking_delta')).toBe(true);
      expect(piEvents.some(e => e.type === 'text_delta')).toBe(true);
      expect(piEvents.some(e => e.type === 'toolcall_end')).toBe(true);
      expect(streamMsg?.stopReason).toBe('toolUse');
      expect(streamMsg?.content).toEqual([
        {type: 'thinking', thinking: 'step 1'},
        {type: 'text', text: 'Hello world'},
        {
          type: 'toolCall',
          id: 'call-1',
          name: 'read_scene',
          arguments: {sceneId: 's-1'},
        },
      ]);
    } finally {
      await mockGateway.close();
    }
  });

  it('boots decoupled agent role without local GatewayModule and routes SessionSummarizer remotely', async () => {
    const gwToken = 'g'.repeat(32);
    const agentToken = 'a'.repeat(32);
    const mockGateway = await startMockGatewayServer(gwToken);
    const stubService = {
      ready: async () => true,
    } as unknown as AgentApplication;
    const agentServer = await startAgentHttpServer({
      service: stubService,
      serviceToken: agentToken,
      httpHost: '127.0.0.1',
      httpPort: 0,
      includeGateway: false,
      remoteGateway: {origin: mockGateway.origin, serviceToken: gwToken},
    });
    try {
      const baseUrl = `http://${agentServer.httpAddress}`;

      // 1. /internal/gateway/* routes must NOT be exposed on decoupled agent role
      const catalogRes = await fetch(`${baseUrl}/internal/gateway/pi-catalog`, {
        headers: {authorization: `Bearer ${agentToken}`},
      });
      expect(catalogRes.status).toBe(404);

      // 2. SessionSummarizerService automatically routes via RemoteGatewayClient
      const summarizer = agentServer.app.get(SessionSummarizerService);
      const summary = await summarizer.summarizeSessionTranscript({
        identity: {actorId: 'a', orgId: 'o', scopeId: 's', projectId: 'p'},
        modelKey: 'gpt-4o',
        transcript: 'User asked to write scene 1.',
      });
      expect(summary).toBe('{"schemaVersion":1,"text":"summary ok"}');
      expect(mockGateway.seenHeaders).toHaveLength(1);
    } finally {
      await agentServer.close();
      await mockGateway.close();
    }
  });
});
