import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type {FastifyReply, FastifyRequest} from 'fastify';
import {ZodError} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';

const filterLogger = createAgentLogger('error');

@Catch()
export class AgentHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const reply = http.getResponse<FastifyReply>();
    if (exception instanceof AgentError) {
      void reply.status(exception.statusCode).send({
        error: exception.code,
        message: exception.message,
      });
      return;
    }
    if (exception instanceof ZodError) {
      void reply.status(400).send({
        error: 'invalid_request',
        message: exception.issues[0]?.message ?? 'Invalid request payload',
        issues: exception.issues,
      });
      return;
    }
    if (exception instanceof HttpException) {
      void reply.status(exception.getStatus()).send(exception.getResponse());
      return;
    }
    const request = http.getRequest<FastifyRequest | undefined>();
    filterLogger.error(
      {
        err: exception,
        method: request?.method,
        url: request?.url,
      },
      'Unhandled HTTP exception',
    );
    void reply.status(500).send({
      error: 'internal_error',
      message: 'Internal server error',
    });
  }
}
