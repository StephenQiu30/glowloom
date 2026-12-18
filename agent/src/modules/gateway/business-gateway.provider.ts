import type {AgentConfig} from '../../config/agent.config.js';
import {createAnthropic} from '@ai-sdk/anthropic';
import {createGoogleGenerativeAI} from '@ai-sdk/google';
import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {wrapLanguageModel} from 'ai';
import type {RunIdentityHeaders} from '../../infrastructure/go-business/run-identity.types.js';
import type {BudgetReservation} from '../../common/run-budget.types.js';
import {createHarnessModelMiddleware} from './gateway.middleware.js';

export type GatewayProtocol = AgentConfig['gatewayProtocol'];

export interface GatewayProviderConfig {
  businessOrigin: string;
  businessToken: string;
  defaultModel: string;
  protocol?: GatewayProtocol;
}

export interface CreateGatewayModelOptions {
  modelKey?: string;
  protocol?: GatewayProtocol;
  reserveModelRequest?: () => Promise<BudgetReservation>;
}

function buildGatewayHeaders(
  businessToken: string,
  identity: RunIdentityHeaders,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${businessToken}`,
    'X-Agent-Audience': 'agent-business',
    'X-Glowloom-Actor-Id': identity.actorId,
    'X-Glowloom-Org-Id': identity.orgId,
    'X-Glowloom-Scope-Id': identity.scopeId,
    'X-Glowloom-Project-Id': identity.projectId,
  };
  if (identity.sessionId) {
    headers['X-Glowloom-Session-Id'] = identity.sessionId;
  }
  if (identity.runId) {
    headers['X-Glowloom-Run-Id'] = identity.runId;
  }
  if (identity.traceparent) {
    headers.traceparent = identity.traceparent;
  }
  return headers;
}

/**
 * Instantiates a native Vercel AI SDK provider pointed at the Go unified
 * channel gateway without any hand-written `fetch` or HTTP proxy code, then
 * wraps it with the Harness LanguageModelMiddleware (Prompt Cache stable anchor
 * pinning, Anthropic session affinity, and pre-dispatch durable budget checks).
 */
export function createGatewayModel(
  config: GatewayProviderConfig,
  identity: RunIdentityHeaders,
  options: CreateGatewayModelOptions | string = {},
): ReturnType<typeof wrapLanguageModel> {
  const normalized: CreateGatewayModelOptions =
    typeof options === 'string' ? {modelKey: options} : options;
  const modelId = normalized.modelKey ?? config.defaultModel;
  const protocol: GatewayProtocol =
    normalized.protocol ?? config.protocol ?? 'openai-compatible';
  const headers = buildGatewayHeaders(config.businessToken, identity);
  // Point directly at Glowloom's single unified OpenRouter-style AI Gateway (/api/ai).
  const gatewayRoot = `${config.businessOrigin.replace(/\/$/, '')}/api/ai`;

  let baseModel;
  switch (protocol) {
    case 'openai':
      baseModel = createOpenAI({
        baseURL: gatewayRoot,
        apiKey: config.businessToken,
        headers,
      }).chat(modelId);
      break;
    case 'openai-responses':
      baseModel = createOpenAI({
        baseURL: gatewayRoot,
        apiKey: config.businessToken,
        headers,
      }).responses(modelId);
      break;
    case 'anthropic':
      baseModel = createAnthropic({
        baseURL: gatewayRoot,
        apiKey: config.businessToken,
        headers,
      })(modelId);
      break;
    case 'google':
      baseModel = createGoogleGenerativeAI({
        baseURL: gatewayRoot,
        apiKey: config.businessToken,
        headers,
      })(modelId);
      break;
    case 'openai-compatible':
    default:
      baseModel = createOpenAICompatible({
        name: 'glowloom',
        baseURL: gatewayRoot,
        apiKey: config.businessToken,
        headers,
        includeUsage: true,
      }).chatModel(modelId);
      break;
  }

  return wrapLanguageModel({
    model: baseModel,
    middleware: createHarnessModelMiddleware({
      ...(identity.sessionId ? {sessionId: identity.sessionId} : {}),
      ...(normalized.reserveModelRequest
        ? {reserveModelRequest: normalized.reserveModelRequest}
        : {}),
    }),
  });
}
