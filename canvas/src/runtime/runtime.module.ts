import {Module, type DynamicModule} from '@nestjs/common';
import type {CanvasConfig} from '../config/canvas.config.js';
import {CanvasRuntimeController} from './canvas-runtime.controller.js';
import {RuntimeAuthGuard} from './runtime-auth.guard.js';
import {RuntimeController} from './runtime.controller.js';
import {RuntimeService} from './runtime.service.js';
import {
  RUNTIME_MAX_CONCURRENT,
  RUNTIME_SERVICE_TOKEN,
} from './runtime.tokens.js';

@Module({
  controllers: [RuntimeController, CanvasRuntimeController],
  providers: [RuntimeService, RuntimeAuthGuard],
})
export class RuntimeModule {
  static register(
    config: Pick<CanvasConfig, 'token' | 'maxConcurrent'>,
  ): DynamicModule {
    return {
      module: RuntimeModule,
      providers: [
        {provide: RUNTIME_MAX_CONCURRENT, useValue: config.maxConcurrent},
        {provide: RUNTIME_SERVICE_TOKEN, useValue: config.token},
      ],
    };
  }
}
