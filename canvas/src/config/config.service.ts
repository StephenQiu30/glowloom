import {Inject, Injectable} from '@nestjs/common';
import type {CanvasConfig} from './canvas.config.js';
import {CANVAS_CONFIG} from './config.tokens.js';

@Injectable()
export class ConfigService {
  constructor(
    @Inject(CANVAS_CONFIG) private readonly currentConfig: CanvasConfig,
  ) {}

  get config(): CanvasConfig {
    return this.currentConfig;
  }

  get host(): string {
    return this.currentConfig.host;
  }

  get port(): number {
    return this.currentConfig.port;
  }

  get grpcAddress(): string {
    return this.currentConfig.grpcAddress;
  }

  get token(): string {
    return this.currentConfig.token;
  }

  get maxConcurrent(): number {
    return this.currentConfig.maxConcurrent;
  }
}
