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
