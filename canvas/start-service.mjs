import {spawn} from 'node:child_process';

const children = {
  'Canvas CRDT': spawn(
    process.execPath,
    ['--enable-source-maps', 'dist/main.js'],
    {
      stdio: 'inherit',
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: '4400',
        GLOWLOOM_CANVAS_GRPC_ADDR: '0.0.0.0:4402',
        GLOWLOOM_COLLAB_RUNTIME_TOKEN:
          process.env.GLOWLOOM_COLLAB_RUNTIME_TOKEN,
        GLOWLOOM_CANVAS_MAX_CONCURRENT:
          process.env.GLOWLOOM_CANVAS_MAX_CONCURRENT,
      },
    },
  ),
  'Canvas service': spawn('/usr/local/bin/glowloom', ['--role=canvas'], {
    stdio: 'inherit',
  }),
};

let stopping = false;
function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of Object.values(children)) child.kill('SIGTERM');
  setTimeout(() => {
    for (const child of Object.values(children)) child.kill('SIGKILL');
  }, 20_000).unref();
}

for (const [name, child] of Object.entries(children)) {
  child.once('error', error => {
    console.error(`${name} failed to start`, error);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    if (stopping) return;
    console.error(`${name} exited unexpectedly`, {code, signal});
    stop(1);
  });
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
