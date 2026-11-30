import { createServer, type IncomingMessage } from "node:http";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { computeCandidate } from "../runtime/candidate.js";
import { buildExpectedBearer, verifyBearerToken } from "./auth.js";
import { classifyRuntimeError, type ConcurrencyGate } from "./concurrency.js";

const computeRoutes = {
  "/v1/initialize": "initialize",
  "/v1/prepare": "prepare",
  "/v1/rename": "rename",
  "/v1/commands": "commands",
} as const;
const maxBodyBytes = 16 * 1024 * 1024;

function send(reply: FastifyReply, status: number, body: unknown) {
  return reply
    .header("Cache-Control", "no-store")
    .type("application/json")
    .code(status)
    .send(body);
}

async function compute(
  action: (typeof computeRoutes)[keyof typeof computeRoutes],
  request: FastifyRequest<{ Body: IncomingMessage }>,
  reply: FastifyReply,
) {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request.body ?? request.raw) {
      const bytes: Buffer = chunk;
      size += bytes.length;
      if (size > maxBodyBytes)
        return send(reply, 413, {
          code: "REQUEST_TOO_LARGE",
          definitive: false,
        });
      chunks.push(bytes);
    }
    let input: unknown;
    try {
      input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(reply, 400, { code: "INVALID_JSON", definitive: false });
    }
    return send(reply, 200, await computeCandidate(action, input));
  } catch (error) {
    const { code, definitive } = classifyRuntimeError(error);
    return send(reply, definitive ? 422 : 503, { code, definitive });
  }
}

export function createHttpServer({
  token,
  gate,
}: {
  token: string;
  gate: ConcurrencyGate;
}) {
  const expected = buildExpectedBearer(token);
  const server = Fastify({
    exposeHeadRoutes: false,
    serverFactory: (handler) =>
      createServer(
        { requestTimeout: 15000, headersTimeout: 5000, maxHeaderSize: 8192 },
        handler,
      ),
  });
  server.removeAllContentTypeParsers();
  server.addContentTypeParser("*", (_request, payload, done) =>
    done(null, payload),
  );
  server.addHook("onRequest", async (request, reply) => {
    if (request.method === "GET" && request.url === "/healthz") return;
    if (!verifyBearerToken(request.headers.authorization, expected)) {
      request.raw.resume();
      return send(reply, 401, { code: "UNAUTHORIZED" });
    }
    if (
      request.method !== "POST" ||
      !Object.hasOwn(computeRoutes, request.url)
    ) {
      request.raw.resume();
      return send(reply, 404, { code: "NOT_FOUND" });
    }
    const release = gate.tryAcquire();
    if (!release) {
      request.raw.resume();
      return send(reply, 503, { code: "BUSY", definitive: false });
    }
    reply.raw.once("close", release);
  });

  server.get("/healthz", (_request, reply) =>
    send(reply, 200, { status: "ok" }),
  );
  for (const [path, action] of Object.entries(computeRoutes)) {
    server.post<{ Body: IncomingMessage }>(path, (request, reply) =>
      compute(action, request, reply),
    );
  }
  return server;
}
