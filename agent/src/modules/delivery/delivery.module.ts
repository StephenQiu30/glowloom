import { Module } from '@nestjs/common';
import { DeliveryRegistryService } from './delivery-registry.service.js';

@Module({
  providers: [DeliveryRegistryService],
  exports: [DeliveryRegistryService],
})
export class DeliveryModule {}
