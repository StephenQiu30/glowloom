import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createSecureServer, type Http2SecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { connectTemporalRuns } from '../src/modules/orchestration/temporal/temporal-worker.runtime.js';

interface TlsPeer {
  authorized: boolean;
  commonName?: string;
}

let certificateDirectory: string;
let server: Http2SecureServer;
let address: string;
let resolvePeer: (peer: TlsPeer) => void;
const peerReady = new Promise<TlsPeer>((resolve) => {
  resolvePeer = resolve;
});

function runOpenSsl(args: string[]): void {
  execFileSync('openssl', args, { stdio: 'pipe' });
}

async function createCertificates(directory: string): Promise<void> {
  const caConfig = path.join(directory, 'ca.cnf');
  await writeFile(
    caConfig,
    [
      '[req]',
      'distinguished_name=dn',
      'prompt=no',
      'x509_extensions=v3_ca',
      '[dn]',
      'CN=Glowloom Temporal Test CA',
      '[v3_ca]',
      'basicConstraints=critical,CA:TRUE',
      'keyUsage=critical,keyCertSign,cRLSign',
      '',
    ].join('\n'),
  );
  runOpenSsl([
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-keyout',
    path.join(directory, 'ca.key'),
    '-out',
    path.join(directory, 'ca.crt'),
    '-config',
    caConfig,
  ]);

  for (const identity of [
    { name: 'server', commonName: 'temporal.test', purpose: 'serverAuth' },
    {
      name: 'client',
      commonName: 'Glowloom Temporal Test Client',
      purpose: 'clientAuth',
    },
  ]) {
    const requestConfig = path.join(directory, `${identity.name}.cnf`);
    await writeFile(
      requestConfig,
      [
        '[req]',
        'distinguished_name=dn',
        'prompt=no',
        '[dn]',
        `CN=${identity.commonName}`,
        '',
      ].join('\n'),
    );
    runOpenSsl([
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(directory, `${identity.name}.key`),
      '-out',
      path.join(directory, `${identity.name}.csr`),
      '-config',
      requestConfig,
    ]);

    const extensions = path.join(directory, `${identity.name}.ext`);
    await writeFile(
      extensions,
      [
        'basicConstraints=critical,CA:FALSE',
        'keyUsage=critical,digitalSignature,keyEncipherment',
        `extendedKeyUsage=${identity.purpose}`,
        ...(identity.name === 'server'
          ? ['subjectAltName=DNS:temporal.test']
          : []),
        '',
      ].join('\n'),
    );
    runOpenSsl([
      'x509',
      '-req',
      '-in',
      path.join(directory, `${identity.name}.csr`),
      '-CA',
      path.join(directory, 'ca.crt'),
      '-CAkey',
      path.join(directory, 'ca.key'),
      '-CAcreateserial',
      '-out',
      path.join(directory, `${identity.name}.crt`),
      '-days',
      '2',
      '-sha256',
      '-extfile',
      extensions,
    ]);
  }
}

describe('Temporal mutual TLS connection', () => {
  beforeAll(async () => {
    certificateDirectory = await mkdtemp(
      path.join(tmpdir(), 'glowloom-temporal-tls-'),
    );
    await createCertificates(certificateDirectory);

    server = createSecureServer({
      key: await readFile(path.join(certificateDirectory, 'server.key')),
      cert: await readFile(path.join(certificateDirectory, 'server.crt')),
      ca: await readFile(path.join(certificateDirectory, 'ca.crt')),
      requestCert: true,
      rejectUnauthorized: true,
    });
    server.on('tlsClientError', () => {});
    server.on('secureConnection', (socket) => {
      resolvePeer({
        authorized: socket.authorized,
        commonName: socket.getPeerCertificate().subject.CN,
      });
    });
    server.on('stream', (stream, headers) => {
      const isSystemInfo = headers[':path']?.endsWith('/GetSystemInfo');
      stream.respond(
        { ':status': 200, 'content-type': 'application/grpc' },
        { waitForTrailers: true },
      );
      stream.on('wantTrailers', () => {
        stream.sendTrailers(
          isSystemInfo
            ? { 'grpc-status': '0' }
            : {
                'grpc-status': '12',
                'grpc-message':
                  'test endpoint does not implement Temporal RPCs',
              },
        );
      });
      stream.end(Buffer.from([0, 0, 0, 0, 0]));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const listenAddress = server.address();
    if (!listenAddress || typeof listenAddress === 'string')
      throw new Error('TLS test server did not bind a TCP port');
    address = `127.0.0.1:${listenAddress.port}`;
  }, 30_000);

  afterAll(async () => {
    if (server?.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    if (certificateDirectory)
      await rm(certificateDirectory, { recursive: true, force: true });
  });

  it('verifies the server CA and hostname and presents the client certificate', async () => {
    const runtime = await connectTemporalRuns({
      address,
      namespace: 'default',
      taskQueue: `temporal-tls-${randomUUID()}`,
      tls: {
        caFile: path.join(certificateDirectory, 'ca.crt'),
        clientCertFile: path.join(certificateDirectory, 'client.crt'),
        clientKeyFile: path.join(certificateDirectory, 'client.key'),
        serverNameOverride: 'temporal.test',
      },
    });

    try {
      await expect(runtime.gateway.start(randomUUID())).rejects.toThrow();
      let peerTimeout: ReturnType<typeof setTimeout> | undefined;
      const peer = await Promise.race([
        peerReady,
        new Promise<null>((resolve) => {
          peerTimeout = setTimeout(() => resolve(null), 2_000);
        }),
      ]);
      if (peerTimeout) clearTimeout(peerTimeout);
      expect(peer).toEqual({
        authorized: true,
        commonName: 'Glowloom Temporal Test Client',
      });
    } finally {
      await runtime.close();
    }
  }, 15_000);
});
