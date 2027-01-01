import {describe, expect, it, jest} from '@jest/globals';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import type {GatewayCandidateChannel} from '@/modules/gateway/gateway.types.js';
import {ProviderFactoryService} from '@/modules/gateway/provider-factory.service.js';

const ark: GatewayCandidateChannel = {
  channelId: 'ark',
  providerId: 'volcengine_ark',
  protocol: 'openai-compatible',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  upstreamModelId: 'deepseek-v4-1-flash-261214',
  textDriver: 'ark_deepseek_text_v1',
  apiKey: 'fixture',
  credentialVersion: 'v1',
  purchaseRevision: '1',
  quotaGroupId: 'test',
  priority: 1,
  maxConcurrency: 1,
  rpmLimit: 1,
};

async function capture(
  profile?: 'asset_cards_v1' | 'review_findings_v1',
  candidate = ark,
  tools = false,
  labels?: string[],
) {
  const http = new HttpClientService();
  const calls: Record<string, unknown>[] = [];
  const spy = jest
    .spyOn(http, 'createControlledFetch')
    .mockReturnValue(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      // A schema rejection is terminal. Never silently resend as plain text.
      return new Response(
        '{"error":{"message":"unsupported","type":"invalid_request_error"}}',
        {status: 400, headers: {'content-type': 'application/json'}},
      );
    });
  try {
    const stream = await new ProviderFactoryService(http).streamText({
      identity: {actorId: 'actor', orgId: 'org', scopeId: 'scope'},
      candidate,
      messages: [{role: 'user', content: 'JSON'}],
      ...(profile
        ? {
            sampling: {
              responseProfile: profile,
              ...(labels ? {reviewLabels: labels} : {}),
            },
          }
        : {}),
      ...(tools
        ? {
            tools: [
              {name: 'lookup', inputSchema: {type: 'object', properties: {}}},
            ],
          }
        : {}),
    });
    const result = await stream.result();
    expect(result.stopReason).toBe('error');
    expect(calls).toHaveLength(1);
    return calls[0]!;
  } finally {
    spy.mockRestore();
  }
}

describe('constrained screenplay delivery', () => {
  it('sends a strict closed asset schema through the actual Pi streaming client', async () => {
    const payload = await capture('asset_cards_v1');
    expect(payload.stream).toBe(true);
    expect(payload.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        strict: true,
        name: 'asset_cards_v1',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['reply', 'cards'],
          properties: {
            reply: {type: 'string'},
            cards: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'title', 'text'],
                properties: {
                  kind: {type: 'string', enum: ['character', 'scene', 'prop']},
                  title: {type: 'string'},
                  text: {type: 'string'},
                },
              },
            },
          },
        },
      },
    });
  });
  it('confines citations to this review, including gaps, without mutating other schemas', async () => {
    for (const labels of [['E1', 'E4', 'E7'], ['E2']]) {
      const payload = await capture('review_findings_v1', ark, false, labels);
      expect(payload.response_format).toMatchObject({
        json_schema: {
          strict: true,
          schema: {
            properties: {
              findings: {
                items: {
                  properties: {
                    citations: {items: {type: 'string', enum: labels}},
                  },
                },
              },
            },
          },
        },
      });
    }
  });
  it('constrains the judgment vocabulary without sending the internal invalid-value fallback', async () => {
    expect((await capture('review_findings_v1')).response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        strict: true,
        name: 'review_findings_v1',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['findings'],
          properties: {
            findings: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['judgment', 'statement', 'citations'],
                properties: {
                  judgment: {
                    type: 'string',
                    enum: ['supported', 'contradicted', 'insufficient'],
                  },
                  statement: {type: 'string'},
                  citations: {type: 'array', items: {type: 'string'}},
                },
              },
            },
          },
        },
      },
    });
  });
  it('leaves normal chat, tools and other releases alone', async () => {
    expect(await capture()).not.toHaveProperty('response_format');
    expect(await capture('asset_cards_v1', ark, true)).not.toHaveProperty(
      'response_format',
    );
    expect(
      await capture('asset_cards_v1', {...ark, upstreamModelId: 'other'}),
    ).not.toHaveProperty('response_format');
    expect(
      await capture('asset_cards_v1', {
        ...ark,
        textDriver: 'openai_chat_text_v1',
      }),
    ).not.toHaveProperty('response_format');
  });
});
