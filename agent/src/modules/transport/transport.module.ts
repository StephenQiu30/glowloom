import { Module, type DynamicModule } from '@nestjs/common';
import {
  AGENT_APPLICATION_TOKEN,
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
} from '../../common/tokens.js';
import type { AgentApplication } from '../session/session.types.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '../gateway/gateway.module.js';
import {
  AgentRuntimeController,
  PROJECT_EVIDENCE_CLEANER,
  PROJECT_EVIDENCE_SHADOW_RUNNER,
  type CleanupProjectEvidence,
} from './grpc/agent-runtime.controller.js';
import type { RunProjectEvidenceShadowPage } from '../orchestration/temporal/project-evidence-shadow.contracts.js';
import { AiGatewayController } from './grpc/ai-gateway.controller.js';
import {
  HealthController,
  type HealthDrainState,
} from './http/health.controller.js';

export interface TransportModuleOptions {
  service: AgentApplication;
  serviceToken: string;
  healthState: HealthDrainState;
  gateway?: GatewayModuleOptions;
  runShadowPage?: RunProjectEvidenceShadowPage;
  cleanupProjectEvidence?: CleanupProjectEvidence;
  gatewayModule?: DynamicModule;
}

@Module({})
export class TransportModule {
  static register(options: TransportModuleOptions): DynamicModule {
    return {
      module: TransportModule,
      imports: [
        options.gatewayModule ?? GatewayModule.register(options.gateway ?? {}),
      ],
      controllers: [
        HealthController,
        AgentRuntimeController,
        AiGatewayController,
      ],
      providers: [
        ...(options.cleanupProjectEvidence
          ? [
              {
                provide: PROJECT_EVIDENCE_CLEANER,
                useValue: options.cleanupProjectEvidence,
              },
            ]
          : []),
        ...(options.runShadowPage
          ? [
              {
                provide: PROJECT_EVIDENCE_SHADOW_RUNNER,
                useValue: options.runShadowPage,
              },
            ]
          : []),
        { provide: AGENT_APPLICATION_TOKEN, useValue: options.service },
        { provide: AGENT_SERVICE_TOKEN, useValue: options.serviceToken },
        { provide: AGENT_HEALTH_STATE_TOKEN, useValue: options.healthState },
      ],
    };
  }
}
