import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);

test('Canvas shuts down when signalled before the gRPC bind result is published', async () => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await promisify(socket.close.bind(socket))();

  const script = `
    import { Server } from '@grpc/grpc-js';
    const bind = Server.prototype.bindAsync;
    Server.prototype.bindAsync = function (address, credentials, callback) {
      return bind.call(this, address, credentials, (error, port) => {
        if (error) return callback(error, port);
        console.log('signalling during startup');
        process.emit('SIGTERM');
        setImmediate(() => callback(null, port));
      });
    };
    const { bootstrapCanvasProcess } = await import('./dist/bootstrap.js');
    await bootstrapCanvasProcess();
  `;
  const {stdout} = await run(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        GLOWLOOM_CANVAS_GRPC_ADDR: '127.0.0.1:0',
        GLOWLOOM_COLLAB_RUNTIME_TOKEN: 'signal-test-runtime-token-32-bytes',
      },
      timeout: 5000,
      killSignal: 'SIGKILL',
    },
  );
  assert.match(stdout, /signalling during startup/);
});
