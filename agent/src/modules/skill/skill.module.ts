import {Module, type DynamicModule, type OnModuleInit} from '@nestjs/common';
import {FsSkillProvider} from '@/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '@/modules/skill/skill-parser.service.js';
import {
  DynamicSkillRegistryService,
  type SkillRegistryOptions,
} from '@/modules/skill/skill-registry.service.js';

export interface SkillModuleOptions {
  builtinDirs: readonly string[];
  mountedDirs?: readonly string[];
  localOverride: boolean;
  dbProvider?: SkillRegistryOptions['dbProvider'];
}

@Module({})
export class SkillModule implements OnModuleInit {
  constructor(private readonly registry: DynamicSkillRegistryService) {}

  async onModuleInit(): Promise<void> {
    await this.registry.discover();
  }

  static register(options: SkillModuleOptions): DynamicModule {
    return {
      module: SkillModule,
      providers: [
        SkillParserService,
        {
          provide: DynamicSkillRegistryService,
          inject: [SkillParserService],
          useFactory: (parser: SkillParserService) =>
            new DynamicSkillRegistryService({
              localProvider: new FsSkillProvider(
                options.builtinDirs,
                'builtin',
                parser,
              ),
              ...(options.mountedDirs?.length
                ? {
                    mountedProvider: new FsSkillProvider(
                      options.mountedDirs,
                      'mounted',
                      parser,
                    ),
                  }
                : {}),
              ...(options.dbProvider ? {dbProvider: options.dbProvider} : {}),
              localOverride: options.localOverride,
            }),
        },
      ],
      exports: [SkillParserService, DynamicSkillRegistryService],
    };
  }
}
