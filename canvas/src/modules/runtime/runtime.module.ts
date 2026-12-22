import {Module} from '@nestjs/common';
import {RuntimeAuthGuard} from '../../common/guards/runtime-auth.guard.js';
import {CanvasRuntimeController} from './grpc/canvas-runtime.controller.js';
import {RuntimeService} from './runtime.service.js';

@Module({
  controllers: [CanvasRuntimeController],
  providers: [RuntimeService, RuntimeAuthGuard],
})
export class RuntimeModule {}
