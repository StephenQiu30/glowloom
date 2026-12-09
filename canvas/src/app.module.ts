import {Module, type DynamicModule} from '@nestjs/common';
import type {CanvasConfig} from './config/canvas.config.js';
import {ConfigModule} from './config/config.module.js';
import {HealthModule} from './modules/health/health.module.js';
import {RuntimeModule} from './modules/runtime/runtime.module.js';

@Module({})
export class AppModule {
  static register(config?: CanvasConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        config ? ConfigModule.forValue(config) : ConfigModule.forRoot(),
        HealthModule,
        RuntimeModule,
      ],
    };
  }
}
