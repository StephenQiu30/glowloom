import 'reflect-metadata';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { protobufPackage } from './generated/proto/glowloom/agent/runtime.js';
import type { HealthDrainState } from './modules/transport/http/health.controller.js';
import type { AgentApplication } from './sessions/types.js';

const maxGrpcMessageBytes = 8 * 1024 * 1024;

export function resolveRuntimeProtoPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../proto/runtime.proto'),
    path.resolve(currentDir, '../proto/runtime.proto'),
    path.resolve(
      currentDir,
      '../../../backend/api/proto/glowloom/agent/runtime.proto',
    ),
    path.resolve(
      currentDir,
      '../../backend/api/proto/glowloom/agent/runtime.proto',
    ),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error('AGENT_PROTO_NOT_FOUND');
  }
  return found;
}

export interface AgentHybridServer {
  app: NestFastifyApplication;
  httpAddress: string;
  grpcAddress: string;
  markDraining(): void;
  close(): Promise<void>;
}

/**
 * Boots the NestJS 11 Hybrid Agent Server:
 * - Fastify 5 HTTP listener (health probes `/healthz`, `/readyz`)
 * - `@nestjs/microservices` gRPC listener (`ts-proto` strongly-typed services)
 */
export async function startAgentHybridServer(options: {
  service: AgentApplication;
  serviceToken: string;
  httpHost: string;
  httpPort: number;
  grpcAddr: string;
}): Promise<AgentHybridServer> {
  const healthState: HealthDrainState = { draining: false };
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register({
      service: options.service,
      serviceToken: options.serviceToken,
      healthState,
    }),
    new FastifyAdapter({ logger: false }),
    { logger: false },
  );

  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      package: protobufPackage,
      protoPath: resolveRuntimeProtoPath(),
      url: options.grpcAddr,
      maxReceiveMessageLength: maxGrpcMessageBytes,
      maxSendMessageLength: maxGrpcMessageBytes,
      loader: {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: false,
        oneofs: true,
      },
    },
  });

  await app.startAllMicroservices();
  await app.listen(options.httpPort, options.httpHost);
  const addressInfo = app.getHttpServer().address();
  const httpAddress =
    typeof addressInfo === 'object' && addressInfo
      ? `${addressInfo.address}:${addressInfo.port}`
      : `${options.httpHost}:${options.httpPort}`;

  return {
    app,
    httpAddress,
    grpcAddress: options.grpcAddr,
    markDraining() {
      healthState.draining = true;
    },
    async close() {
      await app.close();
    },
  };
}
