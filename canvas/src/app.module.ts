import {Module, type DynamicModule} from '@nestjs/common';
import type {CanvasConfig} from './config/canvas.config.js';
import {HealthModule} from './health/health.module.js';
import {RuntimeModule} from './runtime/runtime.module.js';

@Module({imports: [HealthModule]})
export class AppModule {
  static register(config: CanvasConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [RuntimeModule.register(config)],
    };
  }
}
