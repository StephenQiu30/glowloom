package canvasfixture

import (
	"bufio"
	"bytes"
	"context"
	"net"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
)

// RuntimeToken is the synthetic bearer used by the isolated Canvas runtime.
const RuntimeToken = "isolated-test-runtime-token-32-bytes"

// RuntimeClient connects Go tests to the production Canvas gRPC adapter.
func RuntimeClient(t testing.TB) *yjsruntime.Client {
	t.Helper()
	address, listener := runtimeEndpoints(t)
	return yjsruntime.New(address, RuntimeToken).WithCollaborationAddress(listener)
}

// RuntimeURL starts the built Canvas gRPC adapter on an ephemeral port.
func RuntimeURL(t testing.TB) string { address, _ := runtimeEndpoints(t); return address }
func runtimeEndpoints(t testing.TB) (string, string) {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("resolve Canvas fixture path")
	}
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	const script = `
import { startCanvasHybridServer } from './dist/main.js';
const server=await startCanvasHybridServer({
  token: process.argv[1], maxConcurrent: 4, host: '127.0.0.1',
  port: 0, grpcAddress: process.argv[2],
});
console.log('grpc://' + process.argv[2]+' '+new URL(server.httpAddress).host);
`
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	startupDeadline := time.AfterFunc(20*time.Second, cancel)
	defer startupDeadline.Stop()
	cmd := exec.CommandContext(ctx, "node", "--input-type=module", "-e", script, RuntimeToken, address)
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
	if !scanner.Scan() || !startupDeadline.Stop() {
		stop()
		t.Fatalf("Canvas runtime did not start: context=%v, output=%v, stderr=%s", ctx.Err(), scanner.Err(), stderr.String())
	}
	grpcAddress, httpAddress, _ := strings.Cut(scanner.Text(), " ")
	return grpcAddress, httpAddress
}
