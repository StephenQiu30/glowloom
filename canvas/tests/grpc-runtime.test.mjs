import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { startGrpcServer } from "../dist/transport/grpc-server.js";
import { createHttpServer } from "../dist/transport/http-server.js";
import { ConcurrencyGate } from "../dist/transport/concurrency.js";
import { digest, MAX_UPDATE_BYTES } from "../dist/runtime/admission.js";

const token = "canvas-grpc-test-token-at-least-32-bytes-long";

test("Canvas gRPC enforces Bearer auth and shares payload validation with HTTP", async (t) => {
  const gate = new ConcurrencyGate(4);
  const srv = await startGrpcServer({ address: "127.0.0.1:0", token, gate });
  t.after(() => srv.close());
  const http = createHttpServer({ token, gate });
  const origin = await http.listen({ port: 0, host: "127.0.0.1" });
  t.after(() => http.close());

  const def = protoLoader.loadSync(
    fileURLToPath(
      new URL(
        "../../backend/api/proto/glowloom/canvas/runtime.proto",
        import.meta.url,
      ),
    ),
    {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    },
  );
  const loaded = grpc.loadPackageDefinition(def);
  const client = new loaded.glowloom.canvas.CanvasRuntime(
    srv.address,
    grpc.credentials.createInsecure(),
  );
  const meta = new grpc.Metadata();
  meta.add("authorization", `Bearer ${token}`);
  const call = (name, data, metadata = meta) =>
    new Promise((resolve, reject) =>
      client[name](data, metadata, (err, resp) =>
        err ? reject(err) : resolve(resp),
      ),
    );
  const send = (name, payload, updateBytes) =>
    call(name, {
      payload_json: Buffer.from(JSON.stringify(payload)),
      update_bytes: updateBytes,
    });
  const documentId = randomUUID();
  const input = {
    documentId,
    epoch: randomUUID(),
    writerTerm: "1",
    commitSeq: "0",
    document: {
      id: documentId,
      project_id: randomUUID(),
      name: "画布",
      schema_version: 1,
      operation_version: 1,
      nodes: [],
      edges: [],
    },
  };
  try {
    assert.deepEqual(await call("CheckHealth", {}, new grpc.Metadata()), {
      status: "ok",
    });
    await assert.rejects(
      call(
        "Initialize",
        { payload_json: Buffer.from("{}") },
        new grpc.Metadata(),
      ),
      { code: grpc.status.UNAUTHENTICATED },
    );
    await assert.rejects(
      call("Initialize", { payload_json: Buffer.from("not-json") }),
      { code: grpc.status.INVALID_ARGUMENT },
    );

    const initial = await send("Initialize", input);
    const { state } = JSON.parse(initial.payload_json);
    const delta = Buffer.from([0, 0]);
    const prepare = {
      ...input,
      state,
      updateId: randomUUID(),
      payloadHash: digest(delta),
    };
    const accepted = await send("Prepare", prepare, delta);
    assert.equal(JSON.parse(accepted.payload_json).effect, "NO_CHANGE");

    const overLimit = Buffer.alloc(MAX_UPDATE_BYTES + 1);
    for (const [action, payload, code, binary] of [
      ["Initialize", null, "INVALID_BINDING"],
      ["Prepare", [], "INVALID_BINDING", delta],
      ["Initialize", { ...input, writerTerm: 1 }, "INVALID_BINDING"],
      [
        "Initialize",
        { ...input, document: { ...input.document, nodes: [null] } },
        "UNSUPPORTED_SERVICE_DOCUMENT",
      ],
      [
        "Commands",
        { ...input, state, updateId: randomUUID(), projection: [] },
        "INVALID_COMMAND_PROJECTION",
      ],
      [
        "Prepare",
        { ...prepare, update: delta.toString("base64"), restorationNodes: {} },
        "INVALID_RESTORATION",
        delta,
      ],
      [
        "Prepare",
        { ...prepare, update: overLimit.toString("base64") },
        "INVALID_UPDATE",
        overLimit,
      ],
    ]) {
      const response = await send(action, payload, binary);
      assert.equal(response.error_code, code);
      assert.equal(response.definitive, true);
      const httpResponse = await fetch(`${origin}/v1/${action.toLowerCase()}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      assert.equal(httpResponse.status, 422);
      assert.deepEqual(await httpResponse.json(), { code, definitive: true });
    }
  } finally {
    client.close();
  }
});
