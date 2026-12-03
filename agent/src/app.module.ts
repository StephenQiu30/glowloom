import { Module, type DynamicModule } from '@nestjs/common';
import { HttpClientModule } from './infrastructure/http/http-client.module.js';
import {
  TransportModule,
  type TransportModuleOptions,
} from './modules/transport/transport.module.js';

@Module({})
export class AppModule {
  static register(options: TransportModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [HttpClientModule, TransportModule.register(options)],
    };
  }
}
