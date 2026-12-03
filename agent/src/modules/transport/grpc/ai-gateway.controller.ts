import {
  Controller,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import { estimateVideoTokens } from '../../../business/video-metering.js';
import { AgentRpcExceptionFilter } from '../../../common/errors/rpc-exception.filter.js';
import { ServiceAuthGuard } from '../../../common/guards/service-auth.guard.js';
import { TraceContextInterceptor } from '../../../common/interceptors/trace-context.interceptor.js';
import {
  AiRuntimeGatewayControllerMethods,
  type AiRuntimeGatewayController,
  type EstimateVideoTokensRequest,
  type EstimateVideoTokensResponse,
} from '../../../generated/proto/glowloom/agent/runtime.js';

@Controller()
@AiRuntimeGatewayControllerMethods()
@UseGuards(ServiceAuthGuard)
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentRpcExceptionFilter)
export class AiGatewayController implements AiRuntimeGatewayController {
  estimateVideoTokens(
    request: EstimateVideoTokensRequest,
  ): EstimateVideoTokensResponse {
    const tokens = estimateVideoTokens(request);
    if (tokens === undefined) {
      throw new RpcException({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'INVALID_VIDEO_METERING',
      });
    }
    return { tokens: Number(tokens) };
  }
}
