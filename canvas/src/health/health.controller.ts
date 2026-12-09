import {Controller, Get, Header} from '@nestjs/common';

@Controller()
export class HealthController {
  @Get('/healthz')
  @Header('Cache-Control', 'no-store')
  healthz(): {status: 'ok'} {
    return {status: 'ok'};
  }
}
