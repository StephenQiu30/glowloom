import type {Observable} from 'rxjs';
import {collaboration} from './hocuspocus.js';
import {status, type Metadata} from '@grpc/grpc-js';
import {Controller, Inject, UseGuards} from '@nestjs/common';
import {RpcException} from '@nestjs/microservices';
import {classifyRuntimeError} from '../../../common/errors/runtime.errors.js';
import {RuntimeAuthGuard} from '../../../common/guards/runtime-auth.guard.js';
import {
  CanvasRuntimeControllerMethods,
  type CanvasRuntimeController as GeneratedCanvasRuntimeController,
  type CollaborationFrame,
  type ComputeRequest,
  type ComputeResponse,
  type HealthResponse,
} from '../../../generated/proto/glowloom/canvas/runtime.js';
import {
  MAX_RUNTIME_MESSAGE_BYTES,
  type RuntimeAction,
  RuntimeService,
} from '../runtime.service.js';

@Controller()
@CanvasRuntimeControllerMethods()
export class CanvasRuntimeController implements GeneratedCanvasRuntimeController {
  constructor(
    @Inject(RuntimeService) private readonly runtime: RuntimeService,
  ) {}

  @UseGuards(RuntimeAuthGuard)
  initialize(request: ComputeRequest): Promise<ComputeResponse> {
    return this.compute('initialize', request);
  }

  @UseGuards(RuntimeAuthGuard)
  prepare(request: ComputeRequest): Promise<ComputeResponse> {
    return this.compute('prepare', request);
  }

  @UseGuards(RuntimeAuthGuard)
  materialize(request: ComputeRequest): Promise<ComputeResponse> {
    return this.compute('materialize', request);
  }

  @UseGuards(RuntimeAuthGuard)
  preparePositions(request: ComputeRequest): Promise<ComputeResponse> {
    return this.compute('preparePositions', request);
  }

  @UseGuards(RuntimeAuthGuard)
  rename(request: ComputeRequest): Promise<ComputeResponse> {
    return this.compute('rename', request);
  }

  @UseGuards(RuntimeAuthGuard)
  commands(request: ComputeRequest): Promise<ComputeResponse> {
    return this.compute('commands', request);
  }

  @UseGuards(RuntimeAuthGuard)
  hocuspocus(request: Observable<CollaborationFrame>, metadata: Metadata) {
    return collaboration(request, String(metadata.get('canvas-room')[0] ?? ''));
  }

  // The published RPC descriptor must survive older clients and rolling upgrades.
  @UseGuards(RuntimeAuthGuard)
  syncScene(): never {
    throw new RpcException({
      code: status.UNIMPLEMENTED,
      message: 'Scene sync retired. Use the Canvas Yjs gateway.',
    });
  }

  checkHealth(): HealthResponse {
    return {status: 'ok'};
  }

  private async compute(
    action: RuntimeAction,
    request: ComputeRequest,
  ): Promise<ComputeResponse> {
    const release = await this.runtime.acquire();
    if (!release) {
      throw new RpcException({
        code: status.RESOURCE_EXHAUSTED,
        message: 'RUNTIME_BUSY',
      });
    }
    try {
      const payload = request.payload_json;
      if (payload.length > MAX_RUNTIME_MESSAGE_BYTES) {
        throw new RpcException({
          code: status.INVALID_ARGUMENT,
          message: 'REQUEST_TOO_LARGE',
        });
      }
      let input: unknown;
      try {
        input = JSON.parse(payload.toString('utf8'));
      } catch {
        throw new RpcException({
          code: status.INVALID_ARGUMENT,
          message: 'INVALID_JSON',
        });
      }
      try {
        const result = await this.runtime.compute(
          action,
          input,
          request.update_bytes,
        );
        return {
          payload_json: Buffer.from(JSON.stringify(result), 'utf8'),
          error_code: '',
          definitive: false,
        };
      } catch (error) {
        const {code, definitive} = classifyRuntimeError(error);
        if (!definitive) {
          throw new RpcException({code: status.UNAVAILABLE, message: code});
        }
        return {
          payload_json: Buffer.alloc(0),
          error_code: code,
          definitive: true,
        };
      }
    } finally {
      release();
    }
  }
}
