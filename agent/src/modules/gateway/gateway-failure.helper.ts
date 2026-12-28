import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';

// Pi transports errors through a string-only assistant message.
const insufficientFundsMessage = 'gateway:insufficient_funds';

export function gatewayFailureMessage(error: unknown): string {
  if (isInsufficientFunds(error)) return insufficientFundsMessage;
  return error instanceof Error ? error.message : String(error);
}

export function isInsufficientFunds(error: unknown): boolean {
  return (
    (error instanceof BusinessHttpError &&
      error.status === 402 &&
      error.problemCode === 'insufficient_funds') ||
    (error instanceof Error && error.message === insufficientFundsMessage)
  );
}
