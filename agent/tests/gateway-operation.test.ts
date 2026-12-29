import {afterEach, describe, expect, it, jest} from '@jest/globals';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {GatewayCircuitService} from '@/modules/gateway/gateway-circuit.service.js';
import {
  GatewayOperationService,
  gatewayReadSchema,
} from '@/modules/gateway/gateway-operation.service.js';

describe('read-only operations', () => {
  const input = {
    kind: 'models',
    base_url: 'https://example.invalid/v1',
    api_key: 'fixture',
  };
  const circuits = new GatewayCircuitService({
    minimumSamples: 1,
    errorPercent: 50,
    windowMs: 10000,
    resetMs: 30000,
  });
  afterEach(() => circuits.onModuleDestroy());
  const fixture = (reply: () => Response) => {
    const http = new HttpClientService();
    const call = jest.fn<typeof fetch>(async () => reply());
    const factory = jest
      .spyOn(http, 'createControlledFetch')
      .mockReturnValue(call);
    return {
      service: new GatewayOperationService(http, circuits),
      call,
      factory,
      http,
    };
  };
  it.each([
    ['models', '/models', 'authorization', 'Bearer fixture'],
    ['router_models', '/models/user', 'authorization', 'Bearer fixture'],
    ['anthropic_models', '/models?limit=1000', 'x-api-key', 'fixture'],
    ['google_models', '/models?pageSize=200', 'x-goog-api-key', 'fixture'],
  ])(
    'only reads %s without claiming time to first token',
    async (kind, suffix, key, expected) => {
      const raw = '{"data":[{"id":"a"}]}';
      const {service, call, factory} = fixture(() => new Response(raw));
      const out = await service.read(gatewayReadSchema.parse({...input, kind}));
      expect(factory).toHaveBeenCalledWith({
        allowPrivateNetwork: false,
        timeoutMs: 10000,
      });
      expect(call).toHaveBeenCalledTimes(1);
      const [url, options] = call.mock.calls[0]!;
      expect(String(url)).toBe(input.base_url + suffix);
      expect(options?.method).toBe('GET');
      expect(options?.body).toBeUndefined();
      expect(new Headers(options?.headers).get(key!)).toBe(expected);
      expect(Buffer.from(out.payload, 'base64').toString()).toBe(raw);
      expect(out.latency_ms).toBeGreaterThanOrEqual(0);
      expect(out).not.toHaveProperty('ttft_ms');
    },
  );
  it('does not retain error bodies, and isolates only the faulty operation', async () => {
    const {call, service} = fixture(
      () => new Response('credential fixture', {status: 503}),
    );
    const req = gatewayReadSchema.parse(input);
    expect(await service.read(req)).toMatchObject({status: 503, payload: ''});
    await expect(service.read(req)).rejects.toThrow('isolated');
    expect(call).toHaveBeenCalledTimes(1);
    expect(await service.read({...req, kind: 'google_models'})).toMatchObject({
      status: 503,
    });
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('bounds oversized data and keeps exact invoice bytes', async () => {
    const raw = '{"data":{"total_cost":0.01234567890123456789}}';
    const read = gatewayReadSchema.parse({
      ...input,
      base_url: 'https://openrouter.ai/api/v1',
      kind: 'router_cost',
      resource_id: 'gen-00001111',
    });
    const {service, call} = fixture(() => new Response(raw));
    const ok = await service.read(read);
    expect(String(call.mock.calls[0]?.[0])).toBe(
      read.base_url + '/generation?id=gen-00001111',
    );
    expect(Buffer.from(ok.payload, 'base64').toString()).toBe(raw);
    call.mockResolvedValueOnce(new Response('x'.repeat(65537)));
    await expect(service.read(read)).rejects.toThrow('unavailable');
  });
  it('uses only an upgrade for speech and a fixed zero-task lookup for motion', async () => {
    const {service, http, call} = fixture(() => new Response('{}'));
    const upgrade = jest
      .spyOn(http, 'checkSpeechAccess')
      .mockResolvedValue(undefined);
    const reply = await service.read(
      gatewayReadSchema.parse({
        ...input,
        kind: 'speech_access',
        base_url: 'https://openspeech.bytedance.com/api/v3',
      }),
    );
    expect(upgrade).toHaveBeenCalledTimes(1);
    expect(reply.status).toBe(101);
    expect(call).not.toHaveBeenCalled();
    await service.read(
      gatewayReadSchema.parse({
        ...input,
        kind: 'motion_access',
        base_url: 'https://openapi.cv.volces.com',
      }),
    );
    expect(String(call.mock.calls[0]?.[0])).toBe(
      'https://openapi.cv.volces.com/api/common/v3/get_result_v2',
    );
    expect(call.mock.calls[0]?.[1]?.body).toBe(
      '{"req_key":"jimeng_dreamactor_m20_gen_video","task_id":"0"}',
    );
  });
  it.each([
    {base_url: 'http://example.invalid'},
    {base_url: 'https://example.invalid?x=1'},
    {base_url: 'https://example.invalid/../foo'},
    {base_url: 'https://user@example.invalid'},
    {headers: {Host: 'test'}},
    {headers: {Authorization: 'test'}},
    {headers: {'x-title': 'test\r\nHost: test'}},
    {api_key: 'test\ntest'},
    {kind: 'router_cost', resource_id: 'gen-00001111'},
    {kind: 'speech_access'},
    {kind: 'generate'},
    {body: {input: 'ping'}},
    {allow_private_network: true},
  ])('refuses invalid scope %# before any send', bad => {
    expect(gatewayReadSchema.safeParse({...input, ...bad}).success).toBe(false);
  });
  it('refuses private addresses before transport', async () => {
    const service = new GatewayOperationService(
      new HttpClientService(),
      circuits,
    );
    await expect(
      service.read(
        gatewayReadSchema.parse({...input, base_url: 'https://127.0.0.1/v1'}),
      ),
    ).rejects.toThrow('unavailable');
  });
});
