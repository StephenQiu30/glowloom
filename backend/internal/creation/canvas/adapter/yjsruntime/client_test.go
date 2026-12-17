package yjsruntime

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"google.golang.org/grpc"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

type stubRuntimeServer struct {
	canvaspb.UnimplementedCanvasRuntimeServer
	calls atomic.Int32
}

func (s *stubRuntimeServer) Initialize(_ context.Context, _ *canvaspb.ComputeRequest) (*canvaspb.ComputeResponse, error) {
	s.calls.Add(1)
	stateBytes := []byte("stub-state")
	sum := sha256.Sum256(stateBytes)
	payload, err := json.Marshal(application.YjsCandidate{
		State:     stateBytes,
		StateHash: hex.EncodeToString(sum[:]),
		GraphHash: hex.EncodeToString(sum[:]),
	})
	if err != nil {
		return nil, err
	}
	return &canvaspb.ComputeResponse{PayloadJson: payload}, nil
}

func TestClientReusesSingleGRPCConnectionAndClosesCleanly(t *testing.T) {
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := grpc.NewServer()
	stub := &stubRuntimeServer{}
	canvaspb.RegisterCanvasRuntimeServer(srv, stub)
	go func() { _ = srv.Serve(listener) }()
	t.Cleanup(srv.Stop)

	token := "canvas-runtime-pooling-test-token-32-bytes"
	client := New("grpc://"+listener.Addr().String(), token)
	state := application.YjsState{
		YjsBinding: application.YjsBinding{
			DocumentID: uuid.New(),
			Epoch:      uuid.New(),
			WriterTerm: 1,
		},
	}

	if _, err := client.Initialize(t.Context(), state); err != nil {
		t.Fatalf("first Initialize failed: %v", err)
	}
	client.mu.Lock()
	firstConn := client.conn
	client.mu.Unlock()
	if firstConn == nil {
		t.Fatal("expected pooled gRPC connection after first call")
	}

	if _, err := client.Initialize(t.Context(), state); err != nil {
		t.Fatalf("second Initialize failed: %v", err)
	}
	client.mu.Lock()
	secondConn := client.conn
	client.mu.Unlock()
	if firstConn != secondConn {
		t.Fatal("expected Initialize calls to reuse the same gRPC ClientConn")
	}
	if stub.calls.Load() != 2 {
		t.Fatalf("expected 2 RPC calls, got %d", stub.calls.Load())
	}

	if err := client.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
	if _, err := client.Initialize(t.Context(), state); err == nil {
		t.Fatal("expected Initialize after Close to fail")
	}
}
