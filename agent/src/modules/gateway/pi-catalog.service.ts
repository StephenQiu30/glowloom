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
import {resolveBuiltinProviders} from '@/modules/gateway/pi-ai-model.adapter.js';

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

  private resolveProviders(raw: string): BuiltinProvider[] {
    return resolveBuiltinProviders(raw);
  }
}
