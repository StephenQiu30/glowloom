package runtimeclient_test

import (
	"context"
	"errors"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

type catalogServer struct {
	agentpb.UnimplementedAgentRuntimeServer
	project string
	calls   atomic.Int32
	started chan time.Duration
	release chan struct{}
}

func (s *catalogServer) ListBuiltinSkills(ctx context.Context, req *agentpb.ListBuiltinSkillsRequest) (*agentpb.ListBuiltinSkillsResponse, error) {
	id := req.GetProjectId()
	if id == s.project {
		switch s.calls.Add(1) {
		case 1:
			deadline, _ := ctx.Deadline()
			s.started <- time.Until(deadline)
			select {
			case <-s.release:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		case 2:
			return nil, status.Error(codes.Unavailable, "fixture unavailable")
		}
	}
	return &agentpb.ListBuiltinSkillsResponse{Skills: []*agentpb.BuiltinSkill{{Name: "scene", Title: "Scene", Digest: id, Entries: []string{"canvas"}, DeliveryKinds: []string{"text"}}}}, nil
}

func TestBuiltinSkillCatalogOverlappingReads(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	project := uuid.New()
	stub := &catalogServer{project: project.String(), started: make(chan time.Duration, 1), release: make(chan struct{})}
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	server := grpc.NewServer()
	agentpb.RegisterAgentRuntimeServer(server, stub)
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)
	client, err := runtimeclient.New("grpc://"+listener.Addr().String(), strings.Repeat("s", 32))
	require.NoError(t, err)
	first := make(chan error, 1)
	go func() {
		result, err := client.ListBuiltinSkills(ctx, project)
		if err == nil && (len(result) != 1 || result[0].ResourceHash != project.String()) {
			err = errors.New("wrong project response")
		}
		first <- err
	}()
	var deadline time.Duration
	select {
	case deadline = <-stub.started:
	case <-ctx.Done():
		t.Fatal("missing catalog request")
	}
	// A caller can stop waiting without canceling someone else's read.
	short, stop := context.WithTimeout(ctx, 150*time.Millisecond)
	defer stop()
	_, err = client.ListBuiltinSkills(short, project)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.EqualValues(t, 1, stub.calls.Load())
	// Public and unrelated project reads must not wait for the blocked project.
	for _, id := range []uuid.UUID{uuid.Nil, uuid.New()} {
		result, err := client.ListBuiltinSkills(ctx, id)
		require.NoError(t, err)
		require.Len(t, result, 1)
		want := ""
		if id != uuid.Nil {
			want = id.String()
		}
		require.Equal(t, want, result[0].ResourceHash)
	}
	close(stub.release)
	require.NoError(t, <-first)
	require.Greater(t, deadline, 4*time.Second, "allow the Agent's nested business RPC to complete")
	require.LessOrEqual(t, deadline, 7*time.Second)
	// Never retain a successful result, a failed read, or an already canceled waiter.
	_, err = client.ListBuiltinSkills(short, project)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	_, err = client.ListBuiltinSkills(ctx, project)
	require.Equal(t, codes.Unavailable, status.Code(err))
	fresh, err := client.ListBuiltinSkills(ctx, project)
	require.NoError(t, err)
	require.Len(t, fresh, 1)
	require.EqualValues(t, 3, stub.calls.Load())
}
