import {Module} from '@nestjs/common';
import {PiHarnessService} from './pi-harness.service.js';

@Module({
  providers: [PiHarnessService],
  exports: [PiHarnessService],
})
export class HarnessModule {}
