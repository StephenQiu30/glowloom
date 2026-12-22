import type {Observable} from 'rxjs';
import {SceneRooms} from '../engine/scene-room.js';
import {status} from '@grpc/grpc-js';
import {Controller, Inject, UseGuards} from '@nestjs/common';
import {RpcException} from '@nestjs/microservices';
import {classifyRuntimeError} from '../../../common/errors/runtime.errors.js';
import {RuntimeAuthGuard} from '../../../common/guards/runtime-auth.guard.js';
import {
  CanvasRuntimeControllerMethods,
  type CanvasRuntimeController as GeneratedCanvasRuntimeController,
  type ComputeRequest,
  type ComputeResponse,
  type HealthResponse,
  type SceneRequest,
  type SceneResponse,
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
    @Inject(SceneRooms) private readonly scenes: SceneRooms,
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
  syncScene(requests: Observable<SceneRequest>): Observable<SceneResponse> {
    return this.scenes.sync(requests);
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
