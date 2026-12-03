import { Module } from '@nestjs/common';
import { HttpClientModule } from '../http/http-client.module.js';
import { AgentMilvusClientService } from './milvus-client.service.js';

@Module({
  imports: [HttpClientModule],
  providers: [AgentMilvusClientService],
  exports: [AgentMilvusClientService],
})
export class MilvusModule {}
