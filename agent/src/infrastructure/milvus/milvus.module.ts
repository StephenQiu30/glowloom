import { Module } from '@nestjs/common';
import { HttpClientModule } from '../http/http-client.module.js';
import { AgentMilvusClientService } from './milvus-client.service.js';
import { ProjectEvidenceMilvusIndexService } from './project-evidence-milvus-index.service.js';

@Module({
  imports: [HttpClientModule],
  providers: [AgentMilvusClientService, ProjectEvidenceMilvusIndexService],
  exports: [AgentMilvusClientService, ProjectEvidenceMilvusIndexService],
})
export class MilvusModule {}
