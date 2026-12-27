import {Injectable} from '@nestjs/common';
import type {
  AnyModel,
  Api,
  ImageApi,
  ImageModel,
  Model,
} from '@earendil-works/pi-ai';
import {
  getAllBuiltinModels,
  getBuiltinProviders,
  type BuiltinProvider,
} from '@earendil-works/pi-ai/providers/all';
import {HttpClientService} from '../../infrastructure/http/http-client.service.js';

export interface PiCatalogPriceReference {
  currency: string;
  input_per_million?: number;
  output_per_million?: number;
  cached_per_million?: number;
  per_image?: number;
  observed_from_source: string;
}

export interface PiCatalogModelEntry {
  id: string;
  logical_code: string;
  display_name: string;
  capability: 'chat' | 'image' | 'embedding' | 'video' | 'audio';
  protocol: string;
  context_window?: number;
  max_output_tokens?: number;
  supports_streaming?: boolean;
  source: 'pi_native';
  price_reference?: PiCatalogPriceReference;
}

export interface PiSmokeTestInput {
  provider: string;
  api_format: string;
  protocol: string;
  base_url: string;
  upstream_model_id: string;
  api_key: string;
  headers?: Record<string, string> | undefined;
  allow_private_network?: boolean | undefined;
}

export interface PiSmokeTestResult {
  ok: boolean;
  status_code?: number;
  latency_ms: number;
  ttft_ms?: number;
  preview?: string;
  error_message?: string;
}

const PROVIDER_ALIAS: Record<string, BuiltinProvider> = {
  openai: 'openai',
  anthropic: 'anthropic',
  claude: 'anthropic',
  gemini: 'google',
  google: 'google',
  deepseek: 'deepseek',
  openrouter: 'openrouter',
  xai: 'xai',
  groq: 'groq',
  mistral: 'mistral',
  together: 'together',
  fireworks: 'fireworks',
  moonshot: 'moonshotai-cn',
  minimax: 'minimax-cn',
  qwen: 'qwen-token-plan-cn',
  azure: 'azure',
  cloudflare: 'cloudflare-ai-gateway',
};

function isImageModel(m: AnyModel): m is ImageModel<ImageApi> {
  return 'type' in m && m.type === 'image';
}

function isChatModel(m: AnyModel): m is Model<Api> {
  return !('type' in m) || m.type === 'chat';
}

function inferProtocol(
  provider: string,
  api: string,
  isImage: boolean,
): string {
  if (isImage) {
    if (provider === 'openrouter') return 'openrouter_image';
    return 'openai_image';
  }
  if (api === 'anthropic-messages') return 'anthropic';
  if (api === 'google-generative-ai') return 'gemini';
  if (api === 'openai-responses') return 'openai_responses';
  return 'openai_chat';
}

@Injectable()
export class PiCatalogService {
  constructor(private readonly outboundHttp: HttpClientService) {}

  listProviders(): string[] {
    return [...getBuiltinProviders()];
  }

  listModels(providerFilter?: string): PiCatalogModelEntry[] {
    const rawFilter = providerFilter?.trim().toLowerCase() ?? '';
    const providers: BuiltinProvider[] = rawFilter
      ? this.resolveProviders(rawFilter)
      : [...getBuiltinProviders()];

    const out: PiCatalogModelEntry[] = [];
    for (const provider of providers) {
      const models = getAllBuiltinModels(provider);
      for (const m of models) {
        if (isImageModel(m)) {
          out.push({
            id: m.id,
            logical_code: `${provider}/${m.id}`,
            display_name: m.name || m.id,
            capability: 'image',
            protocol: inferProtocol(provider, m.api, true),
            source: 'pi_native',
          });
          continue;
        }
        if (!isChatModel(m)) continue;
        const cost = m.cost;
        const hasCost =
          cost && (cost.input > 0 || cost.output > 0 || cost.cacheRead > 0);
        out.push({
          id: m.id,
          logical_code: `${provider}/${m.id}`,
          display_name: m.name || m.id,
          capability: 'chat',
          protocol: inferProtocol(provider, m.api, false),
          context_window: m.contextWindow,
          max_output_tokens: m.maxTokens,
          supports_streaming: true,
          source: 'pi_native',
          ...(hasCost
            ? {
                price_reference: {
                  currency: 'USD',
                  input_per_million: cost.input,
                  output_per_million: cost.output,
                  cached_per_million: cost.cacheRead,
                  observed_from_source: '@earendil-works/pi-ai',
                },
              }
            : {}),
        });
      }
    }
    return out;
  }

  async smokeTest(input: PiSmokeTestInput): Promise<PiSmokeTestResult> {
    const started = Date.now();
    const baseUrl = input.base_url.replace(/\/+$/, '');
    const customFetch = this.outboundHttp.createControlledFetch({
      timeoutMs: 12_000,
      allowPrivateNetwork: Boolean(input.allow_private_network),
    });

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(input.headers ?? {}),
      };
      let url = `${baseUrl}/chat/completions`;
      let payload: Record<string, unknown> = {
        model: input.upstream_model_id,
        messages: [{role: 'user', content: 'ping'}],
        max_tokens: 1,
      };

      if (input.protocol === 'anthropic' || input.api_format === 'anthropic') {
        url = `${baseUrl}/messages`;
        headers['x-api-key'] = input.api_key;
        headers['anthropic-version'] = '2023-06-01';
        payload = {
          model: input.upstream_model_id,
          messages: [{role: 'user', content: 'ping'}],
          max_tokens: 1,
        };
      } else if (input.protocol === 'gemini' || input.api_format === 'gemini') {
        url = `${baseUrl}/models/${encodeURIComponent(input.upstream_model_id)}:generateContent`;
        headers['x-goog-api-key'] = input.api_key;
        payload = {
          contents: [{parts: [{text: 'ping'}]}],
          generationConfig: {maxOutputTokens: 1},
        };
      } else if (input.protocol === 'openai_responses') {
        url = `${baseUrl}/responses`;
        headers['Authorization'] = `Bearer ${input.api_key}`;
        payload = {
          model: input.upstream_model_id,
          input: 'ping',
          max_output_tokens: 16,
        };
      } else if (
        input.protocol === 'ark_embedding' ||
        input.protocol === 'ark-embedding'
      ) {
        url = `${baseUrl}/embeddings/multimodal`;
        headers['Authorization'] = `Bearer ${input.api_key}`;
        payload = {
          model: input.upstream_model_id,
          input: [{type: 'text', text: 'ping'}],
        };
      } else if (
        input.protocol === 'openai_embedding' ||
        input.protocol === 'embedding'
      ) {
        url = `${baseUrl}/embeddings`;
        headers['Authorization'] = `Bearer ${input.api_key}`;
        payload = {
          model: input.upstream_model_id,
          input: 'ping',
        };
      } else {
        headers['Authorization'] = `Bearer ${input.api_key}`;
      }

      const resp = await customFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      // This non-streaming probe observes response headers only. A model
      // token (and for embeddings, any text at all) is not measured here.
      const latencyMs = Date.now() - started;
      const text = await resp.text();
      if (!resp.ok) {
        return {
          ok: false,
          status_code: resp.status,
          latency_ms: latencyMs,
          error_message: text.slice(0, 300) || `HTTP ${resp.status}`,
        };
      }
      return {
        ok: true,
        status_code: resp.status,
        latency_ms: latencyMs,
        preview: `连通正常 · HTTP ${resp.status} (${latencyMs}ms)`,
      };
    } catch (err) {
      return {
        ok: false,
        latency_ms: Date.now() - started,
        error_message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private resolveProviders(raw: string): BuiltinProvider[] {
    const all = getBuiltinProviders();
    const mapped = PROVIDER_ALIAS[raw];
    if (mapped && all.includes(mapped)) {
      return [mapped];
    }
    return all.filter(p => p.toLowerCase() === raw);
  }
}
