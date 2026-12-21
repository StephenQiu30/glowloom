package runtimeclient_test

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

type aiGatewayStub struct {
	agentpb.UnimplementedAiRuntimeGatewayServer
	token         string
	generateResp  *agentpb.GatewayTextResponse
	generateErr   error
	streamFrames  []*agentpb.GatewayStreamFrame
	streamErr     error
	embeddingResp *agentpb.GatewayEmbeddingResponse
	embeddingErr  error
	lastTextReq   *agentpb.GatewayTextRequest
	lastEmbedReq  *agentpb.GatewayEmbeddingRequest
}

func (s *aiGatewayStub) checkAuth(ctx context.Context) error {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return status.Error(codes.Unauthenticated, "missing metadata")
	}
	if auth := md.Get("authorization"); len(auth) != 1 || auth[0] != "Bearer "+s.token {
		return status.Error(codes.Unauthenticated, "invalid token")
	}
	if aud := md.Get("x-agent-audience"); len(aud) != 1 || aud[0] != "agent" {
		return status.Error(codes.PermissionDenied, "invalid audience")
	}
	return nil
}

func (s *aiGatewayStub) GenerateText(ctx context.Context, req *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
	if err := s.checkAuth(ctx); err != nil {
		return nil, err
	}
	s.lastTextReq = req
	if s.generateErr != nil {
		return nil, s.generateErr
	}
	return s.generateResp, nil
}

func (s *aiGatewayStub) StreamText(req *agentpb.GatewayTextRequest, stream grpc.ServerStreamingServer[agentpb.GatewayStreamFrame]) error {
	if err := s.checkAuth(stream.Context()); err != nil {
		return err
	}
	s.lastTextReq = req
	for _, f := range s.streamFrames {
		if err := stream.Send(f); err != nil {
			return err
		}
	}
	return s.streamErr
}

func (s *aiGatewayStub) GenerateEmbedding(ctx context.Context, req *agentpb.GatewayEmbeddingRequest) (*agentpb.GatewayEmbeddingResponse, error) {
	if err := s.checkAuth(ctx); err != nil {
		return nil, err
	}
	s.lastEmbedReq = req
	if s.embeddingErr != nil {
		return nil, s.embeddingErr
	}
	return s.embeddingResp, nil
}

func startGatewayStubServer(t *testing.T, stub *aiGatewayStub) *runtimeclient.GatewayClient {
	t.Helper()
	lis, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	srv := grpc.NewServer()
	agentpb.RegisterAiRuntimeGatewayServer(srv, stub)
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)

	client, err := runtimeclient.NewGatewayClient("grpc://"+lis.Addr().String(), stub.token)
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func TestGatewayClientGenerateStreamAndEmbedding(t *testing.T) {
	token := strings.Repeat("g", 32)
	stub := &aiGatewayStub{
		token: token,
		generateResp: &agentpb.GatewayTextResponse{
			DispatchId:        "disp-1",
			AttemptId:         "att-1",
			ProviderRequestId: "req-up-1",
			Text:              "hello from vercel ai sdk",
			FinishReason:      "stop",
			Usage: &agentpb.GatewayNormalizedUsage{
				InputTokens:  15,
				OutputTokens: 8,
				TotalTokens:  23,
				Source:       "provider_usage",
			},
		},
		streamFrames: []*agentpb.GatewayStreamFrame{
			{FrameType: "text_delta", TextDelta: "hello "},
			{FrameType: "text_delta", TextDelta: "world"},
			{
				FrameType:         "finish",
				FinishReason:      "stop",
				ProviderRequestId: "req-stream-1",
				Usage: &agentpb.GatewayNormalizedUsage{
					InputTokens:  10,
					OutputTokens: 2,
					TotalTokens:  12,
					Source:       "provider_usage",
				},
			},
		},
		embeddingResp: &agentpb.GatewayEmbeddingResponse{
			DispatchId: "disp-emb-1",
			Embeddings: []*agentpb.GatewayEmbeddingVector{{Values: []float64{0.1, 0.2, 0.3}}},
			Usage: &agentpb.GatewayNormalizedUsage{
				InputTokens: 6,
				TotalTokens: 6,
				Source:      "provider_usage",
			},
		},
	}

	client := startGatewayStubServer(t, stub)

	resp, err := client.GenerateText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"})
	require.NoError(t, err)
	require.Equal(t, "hello from vercel ai sdk", resp.GetText())
	require.Equal(t, "req-up-1", resp.GetProviderRequestId())

	var deltas []string
	var finished bool
	err = client.StreamText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"}, func(frame *agentpb.GatewayStreamFrame) error {
		if frame.GetFrameType() == "text_delta" {
			deltas = append(deltas, frame.GetTextDelta())
		}
		if frame.GetFrameType() == "finish" {
			finished = true
		}
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, []string{"hello ", "world"}, deltas)
	require.True(t, finished)

	emb, err := client.GenerateEmbedding(t.Context(), &agentpb.GatewayEmbeddingRequest{
		ModelKey: "text-embedding-3-small",
		Values:   []string{"hello"},
	})
	require.NoError(t, err)
	require.Len(t, emb.GetEmbeddings(), 1)
	require.Equal(t, []float64{0.1, 0.2, 0.3}, emb.GetEmbeddings()[0].GetValues())
}

func TestGatewayClientErrorClassification(t *testing.T) {
	token := strings.Repeat("h", 32)

	t.Run("proven pre-send unavailable maps to ErrNotSent", func(t *testing.T) {
		stub := &aiGatewayStub{
			token:       token,
			generateErr: status.Error(codes.Unavailable, "provider_pre_send_failed"),
		}
		client := startGatewayStubServer(t, stub)
		_, err := client.GenerateText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"})
		require.True(t, errors.Is(err, application.ErrNotSent))
	})

	for _, message := range []string{"connection refused", "connect: timeout", "shutting_down", "upstream said provider_pre_send_failed"} {
		t.Run(message, func(t *testing.T) {
			client := startGatewayStubServer(t, &aiGatewayStub{token: token, generateErr: status.Error(codes.Unavailable, message)})
			_, err := client.GenerateText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"})
			require.ErrorIs(t, err, domain.ErrUnknown)
		})
	}
	for _, frames := range [][]*agentpb.GatewayStreamFrame{
		{{FrameType: "error", ErrorCode: "provider_auth_failed"}},
		{{FrameType: "error", ErrorCode: "provider_pre_send_failed", ProviderRequestId: "accepted"}},
		{{FrameType: "finish"}, {FrameType: "error", ErrorCode: "provider_pre_send_failed"}},
	} {
		client := startGatewayStubServer(t, &aiGatewayStub{token: token, streamFrames: frames})
		require.ErrorIs(t, client.StreamText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"}, nil), domain.ErrUnknown)
	}

	t.Run("upstream internal error maps to ErrUnknown", func(t *testing.T) {
		stub := &aiGatewayStub{
			token:       token,
			generateErr: status.Error(codes.Internal, "upstream 500"),
		}
		client := startGatewayStubServer(t, stub)
		_, err := client.GenerateText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"})
		require.True(t, errors.Is(err, domain.ErrUnknown))
		require.False(t, errors.Is(err, application.ErrNotSent))
	})

	t.Run("mid-stream error after text delta always maps to ErrUnknown", func(t *testing.T) {
		stub := &aiGatewayStub{
			token: token,
			streamFrames: []*agentpb.GatewayStreamFrame{
				{FrameType: "text_delta", TextDelta: "partial"},
				{FrameType: "error", ErrorCode: "provider_pre_send_failed", ErrorMessage: "late error"},
			},
		}
		client := startGatewayStubServer(t, stub)
		err := client.StreamText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"}, nil)
		require.True(t, errors.Is(err, domain.ErrUnknown))
		require.False(t, errors.Is(err, application.ErrNotSent))
	})

	t.Run("pre-send stream error before any delta maps to ErrNotSent", func(t *testing.T) {
		stub := &aiGatewayStub{
			token: token,
			streamFrames: []*agentpb.GatewayStreamFrame{
				{FrameType: "error", ErrorCode: "provider_pre_send_failed", ErrorMessage: "ECONNREFUSED"},
			},
		}
		client := startGatewayStubServer(t, stub)
		err := client.StreamText(t.Context(), &agentpb.GatewayTextRequest{ModelKey: "gpt-4o"}, nil)
		require.True(t, errors.Is(err, application.ErrNotSent))
	})
}

func (s *aiGatewayStub) UploadMedia(stream grpc.BidiStreamingServer[agentpb.GatewayMediaRequest, agentpb.GatewayMediaChunk]) error {
	req, err := stream.Recv()
	if err != nil {
		return err
	}
	size := len(req.Payload)
	for {
		part, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if part.ApiKey != "" || part.Channel != nil || len(part.Payload) > 512<<10 {
			return status.Error(codes.InvalidArgument, "unexpected metadata")
		}
		size += len(part.Payload)
	}
	if size != 9<<20 {
		return status.Error(codes.InvalidArgument, "truncated media")
	}
	if err := s.checkAuth(stream.Context()); err != nil {
		return err
	}
	if req.ApiKey != "fixture" || req.Adapter != "openai" {
		return status.Error(codes.InvalidArgument, "unexpected channel")
	}
	for i := range 18 {
		chunk := &agentpb.GatewayMediaChunk{Data: make([]byte, 512<<10)}
		if i == 0 {
			chunk.RequestId = "req_fixture"
		}
		if err := stream.Send(chunk); err != nil {
			return err
		}
	}
	return s.streamErr
}

func TestGatewayMediaChunksAndAmbiguousFailure(t *testing.T) {
	for _, fail := range []bool{false, true} {
		stub := &aiGatewayStub{token: strings.Repeat("g", 32)}
		if fail {
			stub.streamErr = status.Error(codes.Unavailable, "interrupted")
		}
		client := startGatewayStubServer(t, stub)
		reply, err := client.GenerateMedia(t.Context(), &agentpb.GatewayMediaRequest{Adapter: "openai", ApiKey: "fixture", Payload: make([]byte, 9<<20)})
		data, id := reply.GetData(), reply.GetRequestId()
		if fail {
			require.ErrorIs(t, err, domain.ErrUnknown)
			require.Empty(t, data)
			continue
		}
		require.NoError(t, err)
		require.Len(t, data, 9<<20)
		require.Equal(t, "req_fixture", id)
	}
}
