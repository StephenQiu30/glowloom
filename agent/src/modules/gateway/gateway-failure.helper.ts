import {AgentError} from '@/common/errors/agent.errors.js';
import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';

// Pi transports errors through a string-only assistant message.
const insufficientFundsMessage = 'gateway:insufficient_funds';
const modelPreSendMessage = 'gateway:provider_pre_send_failed';

export function gatewayFailureMessage(error: unknown): string {
  if (isInsufficientFunds(error)) return insufficientFundsMessage;
  if (error instanceof AgentError && error.code === 'provider_pre_send_failed')
    return modelPreSendMessage;
  const message = error instanceof Error ? error.message : String(error);
  // A provider-supplied description cannot certify that a request was not sent.
  return message === modelPreSendMessage ? 'Gateway request failed' : message;
}

// For the conversation receipt only. Dispatch, retry and settlement decisions
// always use the gateway's original per-attempt evidence.
export function isModelPreSendFailure(error: unknown): boolean {
  return error instanceof Error && error.message === modelPreSendMessage;
}

export function isInsufficientFunds(error: unknown): boolean {
  return (
    (error instanceof BusinessHttpError &&
      error.status === 402 &&
      error.problemCode === 'insufficient_funds') ||
    (error instanceof Error && error.message === insufficientFundsMessage)
  );
}
