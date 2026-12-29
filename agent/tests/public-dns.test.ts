import {describe, expect, it, jest} from '@jest/globals';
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
