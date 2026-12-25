import {Module} from '@nestjs/common';
import {PiHarnessPoolService} from './pi-harness-pool.service.js';
import {PiHarnessService} from './pi-harness.service.js';
import {PrismaHarnessStorageRepository} from './prisma-harness-storage.repository.js';

@Module({
  providers: [
    PrismaHarnessStorageRepository,
    PiHarnessService,
    PiHarnessPoolService,
  ],
  exports: [
    PrismaHarnessStorageRepository,
    PiHarnessService,
    PiHarnessPoolService,
  ],
})
export class HarnessModule {}
