import { Catch, type RpcExceptionFilter } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import { throwError, type Observable } from 'rxjs';
import { AgentError } from '../../sessions/errors.js';

export function mapAgentErrorToGrpcStatus(error: unknown): {
  code: number;
  message: string;
} {
  if (error instanceof AgentError) {
    switch (error.code) {
      case 'run_not_found':
      case 'session_not_found':
      case 'submission_not_found':
      case 'message_not_found':
        return { code: grpc.status.NOT_FOUND, message: error.code };
      case 'invalid_request':
      case 'invalid_cursor':
        return { code: grpc.status.INVALID_ARGUMENT, message: error.code };
      case 'shutting_down':
      case 'no_healthy_channel':
      case 'provider_pre_send_failed':
        return { code: grpc.status.UNAVAILABLE, message: error.code };
      default:
        return { code: grpc.status.FAILED_PRECONDITION, message: error.code };
    }
  }
  return {
    code: grpc.status.INTERNAL,
    message: error instanceof Error ? error.message : 'INTERNAL_ERROR',
  };
}

@Catch()
export class AgentRpcExceptionFilter implements RpcExceptionFilter {
  catch(exception: unknown): Observable<never> {
    if (exception instanceof RpcException) {
      return throwError(() => exception.getError());
    }
    return throwError(() => mapAgentErrorToGrpcStatus(exception));
  }
}
