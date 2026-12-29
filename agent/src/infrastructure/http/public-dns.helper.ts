import {request} from 'node:https';
import {isIP} from 'node:net';

export interface PublicDnsAddress {
  address: string;
  family: 4 | 6;
}

// The resolver is fixed and TLS verifies its hostname. Its bootstrap address
// avoids the system DNS path that may synthesize benchmarking addresses.
export async function resolveCloudflarePublicA(
  hostname: string,
): Promise<PublicDnsAddress[]> {
  const url = new URL('https://cloudflare-dns.com/dns-query');
  url.searchParams.set('name', hostname);
  url.searchParams.set('type', 'A');
  const body = await new Promise<string>((resolve, reject) => {
    const req = request(
      url,
      {
        headers: {accept: 'application/dns-json'},
        signal: AbortSignal.timeout(5000),
        lookup: (_host, options, callback) => {
          if (options.all) callback(null, [{address: '1.1.1.1', family: 4}]);
          else callback(null, '1.1.1.1', 4);
        },
      },
      response => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error('Public DNS resolver unavailable'));
          return;
        }
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
          if (text.length > 65536) {
            response.destroy(new Error('Public DNS response too large'));
          }
        });
        response.on('end', () => resolve(text));
        response.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
  const data: unknown = JSON.parse(body);
  if (
    !data ||
    typeof data !== 'object' ||
    !('Status' in data) ||
    data.Status !== 0 ||
    !('Answer' in data) ||
    !Array.isArray(data.Answer)
  ) {
    throw new Error('Invalid public DNS response');
  }
  const answers = data.Answer as Array<{
    name?: unknown;
    type?: unknown;
    data?: unknown;
  }>;
  const names = new Set([hostname.toLowerCase().replace(/\.$/, '')]);
  for (let i = 0; i < answers.length; i++) {
    for (const answer of answers) {
      if (
        answer.type === 5 &&
        typeof answer.name === 'string' &&
        typeof answer.data === 'string' &&
        names.has(answer.name.toLowerCase().replace(/\.$/, ''))
      ) {
        names.add(answer.data.toLowerCase().replace(/\.$/, ''));
      }
    }
  }
  return answers.flatMap(answer =>
    answer.type === 1 &&
    typeof answer.name === 'string' &&
    names.has(answer.name.toLowerCase().replace(/\.$/, '')) &&
    typeof answer.data === 'string' &&
    isIP(answer.data) === 4
      ? [{address: answer.data, family: 4 as const}]
      : [],
  );
}
