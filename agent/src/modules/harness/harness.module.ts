import {Module} from '@nestjs/common';
import {PiHarnessPoolService} from '@/modules/harness/pi-harness-pool.service.js';
import {PiHarnessService} from '@/modules/harness/pi-harness.service.js';
import {PrismaHarnessStorageRepository} from '@/modules/harness/prisma-harness-storage.repository.js';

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
