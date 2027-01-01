import {z} from 'zod';
import {
  type ScriptResponseProfile,
  assetCards,
  reviewFindings,
} from '@/common/script-output.contracts.js';
export type TextDriverId =
  'openai_chat_text_v1' | 'deepseek_chat_text_v1' | 'ark_deepseek_text_v1';

export interface TextDriverProfile {
  readonly id: TextDriverId;
  readonly isDeepSeekChatReceipt: boolean;
  readonly isArkDeepSeekReceipt: boolean;
  readonly thinkingFormat?: 'zai';
  readonly payloadDefaults: Readonly<Record<string, unknown>>;
}

const TEXT_DRIVER_PROFILES: Readonly<Record<TextDriverId, TextDriverProfile>> =
  {
    openai_chat_text_v1: {
      id: 'openai_chat_text_v1',
      isDeepSeekChatReceipt: false,
      isArkDeepSeekReceipt: false,
      payloadDefaults: {
        service_tier: 'default',
        store: false,
      },
    },
    deepseek_chat_text_v1: {
      id: 'deepseek_chat_text_v1',
      isDeepSeekChatReceipt: true,
      isArkDeepSeekReceipt: false,
      thinkingFormat: 'zai',
      payloadDefaults: {
        thinking: {type: 'disabled'},
      },
    },
    ark_deepseek_text_v1: {
      id: 'ark_deepseek_text_v1',
      isDeepSeekChatReceipt: false,
      isArkDeepSeekReceipt: true,
      thinkingFormat: 'zai',
      payloadDefaults: {
        thinking: {type: 'disabled'},
      },
    },
  };

export function parseTextDriver(
  raw: string | undefined,
): TextDriverId | undefined {
  if (!raw || !Object.hasOwn(TEXT_DRIVER_PROFILES, raw)) {
    return undefined;
  }
  return raw as TextDriverId;
}

export function getTextDriverProfile(
  driver: TextDriverId | undefined,
): TextDriverProfile | undefined {
  return driver ? TEXT_DRIVER_PROFILES[driver] : undefined;
}

// Ark's strict Chat mode accepts a JSON Schema subset. Only enable it for a
// verified upstream release. A channel's URL and the public model alias are
// not enough to identify its wire capabilities.
const scripts = {
  asset_cards_v1: z.toJSONSchema(assetCards, {target: 'openapi-3.0'}),
  review_findings_v1: z.toJSONSchema(reviewFindings, {target: 'openapi-3.0'}),
} satisfies Record<ScriptResponseProfile, unknown>;

export function scriptResponseFormat(
  driver: TextDriverProfile | undefined,
  model: string,
  profile: ScriptResponseProfile,
) {
  if (!driver?.isArkDeepSeekReceipt || model !== 'deepseek-v4-1-flash-261214')
    return undefined;
  return {
    type: 'json_schema',
    json_schema: {name: profile, strict: true, schema: scripts[profile]},
  };
}
