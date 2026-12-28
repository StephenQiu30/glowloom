import {Module} from '@nestjs/common';
import {DeliveryRegistryService} from '@/modules/delivery/delivery-registry.service.js';

@Module({
  providers: [DeliveryRegistryService],
  exports: [DeliveryRegistryService],
})
export class DeliveryModule {}
