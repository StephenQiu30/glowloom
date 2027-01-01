import {describe, expect, it, jest} from '@jest/globals';
import {classifyFailure} from '@/modules/gateway/gateway-failure.adapter.js';
import {resolvePublicHost} from '@/infrastructure/http/http-client.service.js';
import type {PublicDnsAddress} from '@/infrastructure/http/public-dns.helper.js';

describe('public DNS resolution', () => {
  const hostname = 'provider.example.com';
  const synthetic: PublicDnsAddress[] = [
    {address: '198.18.0.77', family: 4},
    {address: '2001:2::52', family: 6},
  ];
  const publicAddress: PublicDnsAddress[] = [
    {address: '101.126.13.31', family: 4},
  ];

  it('resolves an explicitly allowed synthetic host through the public resolver', async () => {
    const resolveDoh = jest
      .fn<(host: string) => Promise<PublicDnsAddress[]>>()
      .mockResolvedValue(publicAddress);
    await expect(
      resolvePublicHost(hostname, {
        lookupHost: async () => synthetic,
        resolveDoh,
        dohHosts: [hostname],
      }),
    ).resolves.toEqual(publicAddress);
    expect(resolveDoh).toHaveBeenCalledWith(hostname);
  });

  const timeout = () =>
    Object.assign(
      new Error('The operation was aborted', {
        cause: Object.assign(new Error('DNS timer'), {name: 'TimeoutError'}),
      }),
      {name: 'AbortError'},
    );
  it('retries only a timed-out DNS lookup before sending, rechecking the answer', async () => {
    const resolveDoh = jest
      .fn<(h: string) => Promise<PublicDnsAddress[]>>()
      .mockRejectedValueOnce(timeout())
      .mockResolvedValueOnce(publicAddress)
      .mockRejectedValueOnce(timeout())
      .mockResolvedValueOnce([{address: '10.0.0.1', family: 4}]);
    const options = {
      lookupHost: async () => synthetic,
      resolveDoh,
      dohHosts: [hostname],
    };
    await expect(resolvePublicHost(hostname, options)).resolves.toEqual(
      publicAddress,
    );
    await expect(resolvePublicHost(hostname, options)).rejects.toThrow(
      /private\/reserved/,
    );
    expect(resolveDoh).toHaveBeenCalledTimes(4);
  });
  it('distinguishes a failed DNS preflight from a cancelled upstream request', async () => {
    const resolveDoh = jest.fn(async (): Promise<PublicDnsAddress[]> => {
      throw timeout();
    });
    const failure = await resolvePublicHost(hostname, {
      lookupHost: async () => synthetic,
      resolveDoh,
      dohHosts: [hostname],
    }).catch((e: unknown) => e);
    expect(classifyFailure(failure)).toMatchObject({
      errorCode: 'provider_connect_failed',
      definitelyPreSend: true,
    });
    expect(resolveDoh).toHaveBeenCalledTimes(2);
    expect(classifyFailure(timeout())).toMatchObject({
      errorCode: 'request_cancelled',
      definitelyPreSend: false,
    });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      resolvePublicHost(hostname, {
        lookupHost: async () => synthetic,
        resolveDoh,
        dohHosts: [hostname],
        signal: cancelled.signal,
      }),
    ).rejects.toBe(cancelled.signal.reason);
    expect(resolveDoh).toHaveBeenCalledTimes(2);
  });
  it('stops before the second lookup if the caller cancelled during DNS', async () => {
    const cancelled = new AbortController();
    const reason = new Error('cancel DNS');
    const resolveDoh = jest.fn(async (): Promise<PublicDnsAddress[]> => {
      cancelled.abort(reason);
      throw timeout();
    });
    await expect(
      resolvePublicHost(hostname, {
        lookupHost: async () => synthetic,
        resolveDoh,
        dohHosts: [hostname],
        signal: cancelled.signal,
      }),
    ).rejects.toBe(reason);
    expect(resolveDoh).toHaveBeenCalledTimes(1);
  });
  it.each(['AbortError', 'Error'])(
    'does not retry a different resolver error: %s',
    async name => {
      const failure = Object.assign(new Error('different failure'), {name});
      const resolveDoh = jest.fn(async (): Promise<PublicDnsAddress[]> => {
        throw failure;
      });
      await expect(
        resolvePublicHost(hostname, {
          lookupHost: async () => synthetic,
          resolveDoh,
          dohHosts: [hostname],
        }),
      ).rejects.toBe(failure);
      expect(resolveDoh).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {records: synthetic, hosts: []},
    {records: [{address: '10.0.0.1', family: 4 as const}], hosts: [hostname]},
    {
      records: [...synthetic, {address: '10.0.0.1', family: 4 as const}],
      hosts: [hostname],
    },
    {records: [...synthetic, ...publicAddress], hosts: [hostname]},
  ])(
    'fails closed for unapproved or mixed private answers',
    async ({records, hosts}) => {
      const resolveDoh = jest.fn(async () => publicAddress);
      await expect(
        resolvePublicHost(hostname, {
          lookupHost: async () => records,
          resolveDoh,
          dohHosts: hosts,
        }),
      ).rejects.toThrow(/private\/reserved/);
      expect(resolveDoh).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{address: '127.0.0.1', family: 4 as const}],
    [{address: '198.18.0.1', family: 4 as const}],
    [{address: 'not-an-ip', family: 4 as const}],
  ])('rejects unsafe public resolver answers', async (...records) => {
    await expect(
      resolvePublicHost(hostname, {
        lookupHost: async () => synthetic,
        resolveDoh: async () => records,
        dohHosts: [hostname],
      }),
    ).rejects.toThrow(/private\/reserved/);
  });

  it('keeps normal public DNS without contacting the fallback', async () => {
    const resolveDoh = jest.fn(async () => synthetic);
    await expect(
      resolvePublicHost(hostname, {
        lookupHost: async () => publicAddress,
        resolveDoh,
        dohHosts: [hostname],
      }),
    ).resolves.toEqual(publicAddress);
    expect(resolveDoh).not.toHaveBeenCalled();
  });
});
