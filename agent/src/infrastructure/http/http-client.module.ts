import {Global, Module} from '@nestjs/common';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';

@Global()
@Module({
  providers: [HttpClientService],
  exports: [HttpClientService],
})
export class HttpClientModule {}
