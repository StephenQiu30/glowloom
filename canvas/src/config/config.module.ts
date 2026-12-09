import {Global, Module, type DynamicModule} from '@nestjs/common';
import {loadConfig, type CanvasConfig} from './canvas.config.js';
import {ConfigService} from './config.service.js';
import {CANVAS_CONFIG} from './config.tokens.js';

@Global()
@Module({})
export class ConfigModule {
  static forRoot(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    return {
      module: ConfigModule,
      providers: [
        {
          provide: CANVAS_CONFIG,
          useFactory: (): CanvasConfig => loadConfig(env),
        },
        ConfigService,
      ],
      exports: [CANVAS_CONFIG, ConfigService],
    };
  }

  static forValue(config: CanvasConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [
        {
          provide: CANVAS_CONFIG,
          useValue: config,
        },
        ConfigService,
      ],
      exports: [CANVAS_CONFIG, ConfigService],
    };
  }
}
