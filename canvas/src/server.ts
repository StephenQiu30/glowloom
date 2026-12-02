import { loadConfig } from "./config.js";
import { createHttpServer } from "./transport/http-server.js";
import { ConcurrencyGate } from "./transport/concurrency.js";
import {
  startGrpcServer,
  type CanvasGrpcServer,
} from "./transport/grpc-server.js";

const config = loadConfig(process.env);
const gate = new ConcurrencyGate(config.maxConcurrent);
const httpServer = createHttpServer({ token: config.token, gate });

let grpcServer: CanvasGrpcServer | undefined;
let closing: Promise<void> | undefined;

async function start(): Promise<void> {
  await httpServer.listen({ port: config.port, host: config.host });
  if (closing) return;
  grpcServer = await startGrpcServer({
    address: config.grpcAddress,
    token: config.token,
    gate,
  });
}

function close(): Promise<void> {
  closing ??= (async () => {
    const deadline = setTimeout(() => {
      process.exit(1);
    }, 15000);
    deadline.unref();
    try {
      // A listener remains owned by startup until bind settles.
      await startup.catch(() => {});
      const results = await Promise.allSettled([
        httpServer.close(),
        grpcServer?.close(),
      ]);
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
    } finally {
      clearTimeout(deadline);
    }
  })();
  return closing;
}

function onSignal(): void {
  void close().catch(() => {
    process.exitCode = 1;
  });
}

process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);

const startup = start();
try {
  await startup;
} catch (error) {
  await close().catch(() => {});
  throw error;
}
