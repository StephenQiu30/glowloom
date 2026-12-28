import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type {FastifyReply} from 'fastify';
import {ZodError} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';

@Catch()
export class AgentHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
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
    void reply.status(500).send({
      error: 'internal_error',
      message: 'Internal server error',
    });
  }
}
