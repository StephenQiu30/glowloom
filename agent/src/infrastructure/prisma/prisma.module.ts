import {Global, Module, type DynamicModule} from '@nestjs/common';
import {
  PrismaService,
  type PrismaDatabaseBundle,
} from '@/infrastructure/prisma/prisma.service.js';

export interface PrismaModuleOptions {
  bundle: PrismaDatabaseBundle;
  ownsBundle?: boolean;
}

@Global()
@Module({})
export class PrismaModule {
  static register(options: PrismaModuleOptions): DynamicModule {
    return {
      module: PrismaModule,
      providers: [
        {
          provide: PrismaService,
          useValue: new PrismaService(
            options.bundle,
            options.ownsBundle ?? false,
          ),
        },
      ],
      exports: [PrismaService],
    };
  }
}
