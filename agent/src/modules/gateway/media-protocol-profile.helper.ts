export interface ImageProtocolProfile {
  readonly adapter: string;
  readonly path: string;
  readonly omitCountField: boolean;
  readonly clientRequestIdMode: 'always' | 'attempt_only' | 'never';
}

export interface VideoProtocolProfile {
  readonly adapter: string;
  readonly startPath: string;
  readonly queryPath?: string;
  readonly clientRequestIdOnStart: boolean;
  readonly validateContentArray: boolean;
}

export interface NativeMediaProfile {
  readonly adapter: string;
  readonly signedQueryAction?: boolean;
  readonly signedHeaders?: readonly string[];
  readonly imagePathSuffix?: string;
  readonly audioPathSuffix?: string;
  readonly videoTaskPathSuffix?: string;
  readonly clientRequestIdHeader?: boolean;
  readonly usesGetForTaskQuery?: boolean;
}

const IMAGE_PROTOCOL_PROFILES: Readonly<Record<string, ImageProtocolProfile>> =
  {
    openai: {
      adapter: 'openai',
      path: '/images/generations',
      omitCountField: false,
      clientRequestIdMode: 'attempt_only',
    },
    volcengine_ark: {
      adapter: 'volcengine_ark',
      path: '/images/generations',
      omitCountField: true,
      clientRequestIdMode: 'always',
    },
    openrouter: {
      adapter: 'openrouter',
      path: '/images',
      omitCountField: false,
      clientRequestIdMode: 'never',
    },
    compatible: {
      adapter: 'compatible',
      path: '/images/generations',
      omitCountField: false,
      clientRequestIdMode: 'never',
    },
  };

const VIDEO_PROTOCOL_PROFILES: Readonly<Record<string, VideoProtocolProfile>> =
  {
    volcengine_ark: {
      adapter: 'volcengine_ark',
      startPath: '/contents/generations/tasks',
      clientRequestIdOnStart: true,
      validateContentArray: true,
    },
    byteplus: {
      adapter: 'byteplus',
      startPath: '/contents/generations/tasks',
      clientRequestIdOnStart: false,
      validateContentArray: false,
    },
    openrouter: {
      adapter: 'openrouter',
      startPath: '/videos',
      clientRequestIdOnStart: false,
      validateContentArray: false,
    },
    volcengine_avatar: {
      adapter: 'volcengine_avatar',
      startPath: '/api/common/v3/submit_task',
      queryPath: '/api/common/v3/get_result',
      clientRequestIdOnStart: false,
      validateContentArray: false,
    },
    volcengine_motion: {
      adapter: 'volcengine_motion',
      startPath: '/api/common/v3/submit_task_v2',
      queryPath: '/api/common/v3/get_result_v2',
      clientRequestIdOnStart: false,
      validateContentArray: false,
    },
  };

const NATIVE_MEDIA_PROFILES: Readonly<Record<string, NativeMediaProfile>> = {
  volcengine_music: {
    adapter: 'volcengine_music',
    signedQueryAction: true,
    signedHeaders: ['Authorization', 'X-Date', 'X-Content-Sha256'],
  },
  volcengine_ark: {
    adapter: 'volcengine_ark',
    imagePathSuffix: '/images/generations',
    audioPathSuffix: '/contents/generations',
    videoTaskPathSuffix: '/contents/generations/tasks',
    clientRequestIdHeader: true,
    usesGetForTaskQuery: true,
  },
  byteplus: {
    adapter: 'byteplus',
    imagePathSuffix: '/images/generations',
    videoTaskPathSuffix: '/contents/generations/tasks',
    usesGetForTaskQuery: true,
  },
  openrouter: {
    adapter: 'openrouter',
    imagePathSuffix: '/images',
  },
};

export function getImageProtocolProfile(
  adapter: string,
): ImageProtocolProfile | undefined {
  const key = adapter.trim().toLowerCase();
  return Object.hasOwn(IMAGE_PROTOCOL_PROFILES, key)
    ? IMAGE_PROTOCOL_PROFILES[key]
    : undefined;
}

export function getVideoProtocolProfile(
  adapter: string,
): VideoProtocolProfile | undefined {
  const key = adapter.trim().toLowerCase();
  return Object.hasOwn(VIDEO_PROTOCOL_PROFILES, key)
    ? VIDEO_PROTOCOL_PROFILES[key]
    : undefined;
}

export interface AudioProtocolProfile {
  readonly adapter: string;
  readonly omniPromptPath: string;
  readonly sseStreamPath: string;
  readonly apiKeyHeader: string;
  readonly requestIdHeader: string;
  readonly resourceIdHeader: string;
  readonly usageReturnHeader: string;
}

const AUDIO_PROTOCOL_PROFILES: Readonly<Record<string, AudioProtocolProfile>> =
  {
    volcengine_speech: {
      adapter: 'volcengine_speech',
      omniPromptPath: '/tts/create',
      sseStreamPath: '/tts/unidirectional/sse',
      apiKeyHeader: 'X-Api-Key',
      requestIdHeader: 'X-Api-Request-Id',
      resourceIdHeader: 'X-Api-Resource-Id',
      usageReturnHeader: 'X-Control-Require-Usage-Tokens-Return',
    },
  };

export function getAudioProtocolProfile(
  adapter: string,
): AudioProtocolProfile | undefined {
  const key = adapter.trim().toLowerCase();
  return Object.hasOwn(AUDIO_PROTOCOL_PROFILES, key)
    ? AUDIO_PROTOCOL_PROFILES[key]
    : undefined;
}

export function getNativeMediaProfile(
  adapter: string,
): NativeMediaProfile | undefined {
  const key = adapter.trim().toLowerCase();
  return Object.hasOwn(NATIVE_MEDIA_PROFILES, key)
    ? NATIVE_MEDIA_PROFILES[key]
    : undefined;
}
