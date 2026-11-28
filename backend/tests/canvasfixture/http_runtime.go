package canvasfixture

import (
	"bufio"
	"bytes"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
)

// RuntimeToken is the synthetic bearer used by the isolated Canvas HTTP fixture.
const RuntimeToken = "isolated-test-runtime-token-32-bytes"

// RuntimeClient connects Go tests to the production Canvas HTTP adapter.
func RuntimeClient(t testing.TB) *yjsruntime.Client {
	t.Helper()
	return yjsruntime.New(RuntimeURL(t), RuntimeToken)
}

// RuntimeURL starts the built production Canvas HTTP adapter on an ephemeral port.
func RuntimeURL(t testing.TB) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve Canvas fixture path")
	}
	const script = `
import { createHttpServer } from './dist/transport/http-server.js';
import { ConcurrencyGate } from './dist/transport/concurrency.js';
const server = createHttpServer({ token: process.argv[1], gate: new ConcurrencyGate(4) });
console.log(await server.listen({ port: 0, host: '127.0.0.1' }));
`
	cmd := exec.CommandContext(t.Context(), "node", "--input-type=module", "-e", script, RuntimeToken)
	cmd.Dir = filepath.Join(filepath.Dir(file), "../../..", "canvas")
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	stop := sync.OnceFunc(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	t.Cleanup(stop)
	scanner := bufio.NewScanner(pipe)
	if !scanner.Scan() {
		stop()
		t.Fatalf("Canvas runtime did not start: %v %s", scanner.Err(), stderr.String())
	}
	return scanner.Text()
}
