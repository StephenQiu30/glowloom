export class UpstreamHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly url: string,
    readonly bodyText: string,
    readonly retryable: boolean,
    message?: string,
  ) {
    super(message ?? `Upstream HTTP ${statusCode} for ${url}`);
    this.name = 'UpstreamHttpError';
  }
}
