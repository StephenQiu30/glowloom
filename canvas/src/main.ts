import 'reflect-metadata';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {NestFactory} from '@nestjs/core';
import {Transport, type MicroserviceOptions} from '@nestjs/microservices';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {fastify} from 'fastify';
import {AppModule} from './app.module.js';
import {loadConfig, type CanvasConfig} from './config/canvas.config.js';
import {protobufPackage} from './generated/proto/glowloom/canvas/runtime.js';
import {MAX_RUNTIME_MESSAGE_BYTES} from './modules/runtime/runtime.service.js';

export function resolveRuntimeProtoPath(): string {
  const candidates = [
    resolve(import.meta.dirname, '../proto/runtime.proto'),
    resolve(
      import.meta.dirname,
      '../../backend/api/proto/glowloom/canvas/runtime.proto',
    ),
  ];
  const found = candidates.find(candidate => existsSync(candidate));
  if (!found) {
    throw new Error('CANVAS_PROTO_NOT_FOUND');
  }
  return found;
}

export interface CanvasHybridServer {
  app: NestFastifyApplication;
  httpAddress: string;
  close(): Promise<void>;
}

/** Starts the Canvas Fastify HTTP and Nest gRPC listeners. */
export async function startCanvasHybridServer(
  config: CanvasConfig,
): Promise<CanvasHybridServer> {
  const protoPath = resolveRuntimeProtoPath();
  const server = fastify({
    exposeHeadRoutes: false,
    serverFactory: handler =>
      createServer(
        {requestTimeout: 15_000, headersTimeout: 5_000, maxHeaderSize: 8192},
        handler,
      ),
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(config),
    new FastifyAdapter(server),
    {bodyParser: false, abortOnError: false, logger: false},
  );
  try {
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: protobufPackage,
        protoPath,
        url: config.grpcAddress,
        maxReceiveMessageLength: MAX_RUNTIME_MESSAGE_BYTES,
        maxSendMessageLength: MAX_RUNTIME_MESSAGE_BYTES,
        channelOptions: {
          'grpc.keepalive_permit_without_calls': 1,
          'grpc.http2.min_ping_interval_without_data_ms': 10_000,
        },
        gracefulShutdown: true,
        loader: {
          keepCase: true,
          longs: String,
          enums: String,
          defaults: true,
          oneofs: true,
        },
      },
    });

    await app.startAllMicroservices();
    await app.listen(config.port, config.host);
    return {
      app,
      httpAddress: await app.getUrl(),
      close: () => app.close(),
    };
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
}

/** Canvas process entry point. Shutdown waits for any in-progress listener bind. */
export async function bootstrap(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const config = loadConfig(env);
  const startup = Promise.resolve().then(() => startCanvasHybridServer(config));
  let closing: Promise<void> | undefined;

  const close = (): Promise<void> => {
    closing ??= (async () => {
      const deadline = setTimeout(() => {
        process.exit(1);
      }, 15_000);
      deadline.unref();
      try {
        const server = await startup.catch(() => undefined);
        await server?.close();
      } finally {
        clearTimeout(deadline);
      }
    })();
    return closing;
  };

  const onSignal = (): void => {
    void close().catch(() => {
      process.exitCode = 1;
    });
  };

  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  try {
    await startup;
    if (closing) {
      await closing;
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
    }
  } catch (error) {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    throw error;
  }
}

const entrypoint = process.argv[1];
const isDirectExecution =
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entrypoint)).href;

if (isDirectExecution) {
  await bootstrap();
}
