// Package yjsruntime calls the private JavaScript candidate runtime over gRPC.
package yjsruntime

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

const maxRuntimeMessageBytes = 16 << 20

// Client has no credentials or addresses supplied by canvas clients.
type Client struct {
	target, token, collaborationAddress string
	mu                                  sync.Mutex
	conn                                *grpc.ClientConn
	client                              canvaspb.CanvasRuntimeClient
	closed                              bool
}

// New constructs a private runtime client with bounded requests.
func New(base, token string) *Client {
	target, valid := strings.CutPrefix(strings.TrimSpace(base), "grpc://")
	if !valid {
		target = ""
	}
	return &Client{target: target, token: token, collaborationAddress: "127.0.0.1:4400"}
}

// Close releases the pooled gRPC connection to the private runtime.
func (c *Client) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	if c.conn == nil {
		return nil
	}
	conn := c.conn
	c.conn = nil
	c.client = nil
	return conn.Close()
}

func (c *Client) runtimeClient() (canvaspb.CanvasRuntimeClient, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, fmt.Errorf("collaboration runtime client closed")
	}
	if c.client != nil {
		return c.client, nil
	}
	conn, err := grpc.NewClient(
		c.target,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithKeepaliveParams(keepalive.ClientParameters{
			Time:                30 * time.Second,
			Timeout:             10 * time.Second,
			PermitWithoutStream: true,
		}),
		grpc.WithDefaultCallOptions(
			grpc.MaxCallRecvMsgSize(maxRuntimeMessageBytes),
			grpc.MaxCallSendMsgSize(maxRuntimeMessageBytes),
		),
	)
	if err != nil {
		return nil, fmt.Errorf("connect collaboration runtime: %w", err)
	}
	c.conn = conn
	c.client = canvaspb.NewCanvasRuntimeClient(conn)
	return c.client, nil
}

// Initialize converts an authorized durable snapshot without committing it.
func (c *Client) Initialize(ctx context.Context, state application.YjsState) (application.YjsCandidate, error) {
	return c.call(ctx, "initialize", state, nil)
}

// Prepare computes an isolated candidate bound to the current durable state.
func (c *Client) Prepare(ctx context.Context, state application.YjsState, update application.YjsUpdate) (application.YjsCandidate, error) {
	var guardBaseSeq *application.Revision
	if update.Guard != nil {
		guardBaseSeq = &update.Guard.BaseSeq
	}
	// Reserve the identity here, never in a browser message. An older runtime
	// ignores the optional hint and the store allocates its normal checkpoint.
	next := uuid.New()
	prepared, err := c.call(ctx, "prepare", struct {
		application.YjsState
		CheckpointID     uuid.UUID             `json:"positionCheckpointId"`
		UpdateID         string                `json:"updateId"`
		PayloadHash      string                `json:"payloadHash"`
		RestorationNodes []application.NodeDTO `json:"restorationNodes"`
		GuardBaseSeq     *application.Revision `json:"guardBaseSeq,omitempty"`
	}{state, next, update.UpdateID.String(), update.PayloadHash, state.RestorationNodes, guardBaseSeq}, update.Update)
	if err == nil && prepared.PositionCheckpointID != nil && *prepared.PositionCheckpointID != next {
		return application.YjsCandidate{}, fmt.Errorf("unexpected prepared checkpoint identity")
	}
	return prepared, err
}

// Rename produces a title-only delta through the same isolated admission runtime.
func (c *Client) Rename(ctx context.Context, state application.YjsState, key uuid.UUID, name string) (application.YjsCandidate, error) {
	return c.call(ctx, "rename", struct {
		application.YjsState
		UpdateID uuid.UUID `json:"updateId"`
		Name     string    `json:"name"`
	}{state, key, name}, nil)
}

// Commands computes an exact-prefix semantic command through the shared model.
func (c *Client) Commands(ctx context.Context, state application.YjsState, key uuid.UUID, projection application.DocumentDTO) (application.YjsCandidate, error) {
	return c.call(ctx, "commands", struct {
		application.YjsState
		UpdateID   uuid.UUID               `json:"updateId"`
		Projection application.DocumentDTO `json:"projection"`
	}{state, key, projection}, nil)
}

func (c *Client) call(ctx context.Context, action string, input any, updateBytes []byte) (application.YjsCandidate, error) {
	var result application.YjsCandidate
	err := c.compute(ctx, action, input, updateBytes, &result)
	return result, err
}

// Materialize replays a bounded checkpoint tail outside the database lock.
func (c *Client) Materialize(ctx context.Context, base application.PositionBase, state []byte, tail [][]byte, warm bool) ([]byte, bool, error) {
	var out struct {
		State []byte `json:"state"`
		Ready bool   `json:"ready"`
	}
	err := c.compute(ctx, "materialize", struct {
		application.PositionBase
		Tail [][]byte `json:"tail"`
		Warm bool     `json:"warm"`
	}{base, tail, warm}, state, &out)
	return out.State, out.Ready, err
}

// RetainPositions renews an existing index using just its identity. The
// runtime cannot rebuild an evicted document from this metadata.
func (c *Client) RetainPositions(ctx context.Context, base application.PositionBase) (bool, error) {
	var out struct {
		Ready bool `json:"ready"`
	}
	err := c.compute(ctx, "materialize", struct {
		application.PositionBase
		RetainOnly bool `json:"retainOnly"`
	}{base, true}, nil, &out)
	return out.Ready, err
}

// PreparePositions never sends the full graph or a browser-supplied patch.
func (c *Client) PreparePositions(ctx context.Context, base application.PositionBase, input application.YjsUpdate) (application.PositionCandidate, error) {
	var out application.PositionCandidate
	id, err := uuid.NewV7()
	if err != nil {
		return out, err
	}
	err = c.compute(ctx, "positions", struct {
		application.PositionBase
		Checkpoint  bool      `json:"checkpoint"`
		TextEdits   bool      `json:"textEdits"`
		NextID      uuid.UUID `json:"nextId"`
		UpdateID    uuid.UUID `json:"updateId"`
		PayloadHash string    `json:"payloadHash"`
	}{base, base.Checkpoint(), !base.CheckGuard && input.Guard != nil && input.Guard.BaseSeq == base.CommitSeq, id, input.UpdateID, input.PayloadHash}, input.Update, &out)
	if status.Code(err) == codes.Unimplemented {
		return application.PositionCandidate{}, nil
	}
	if err == nil && (out.Text != nil || len(out.Moves) > 0 || len(out.Sizes) > 0 || len(out.GuardTargets) > 0) && out.NextID != id {
		return application.PositionCandidate{}, fmt.Errorf("unexpected position checkpoint identity")
	}
	return out, err
}

func (c *Client) compute(ctx context.Context, action string, input any, updateBytes []byte, result any) error {
	if c.target == "" || len(c.token) < 32 {
		return fmt.Errorf("collaboration runtime not configured")
	}
	body, err := json.Marshal(input)
	if err != nil {
		return err
	}
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	callCtx = metadata.NewOutgoingContext(callCtx, metadata.Pairs("authorization", "Bearer "+c.token))

	client, err := c.runtimeClient()
	if err != nil {
		return err
	}
	req := &canvaspb.ComputeRequest{PayloadJson: body, UpdateBytes: updateBytes}

	var resp *canvaspb.ComputeResponse
	switch action {
	case "initialize":
		resp, err = client.Initialize(callCtx, req)
	case "prepare":
		resp, err = client.Prepare(callCtx, req)
	case "materialize":
		resp, err = client.Materialize(callCtx, req)
	case "positions":
		resp, err = client.PreparePositions(callCtx, req)
	case "rename":
		resp, err = client.Rename(callCtx, req)
	case "commands":
		resp, err = client.Commands(callCtx, req)
	default:
		return fmt.Errorf("unsupported collaboration action %q", action)
	}
	if err != nil {
		return fmt.Errorf("collaboration runtime unavailable: %w", err)
	}
	if resp.GetDefinitive() && resp.GetErrorCode() != "" {
		return &application.YjsRejection{Code: resp.GetErrorCode()}
	}
	if len(resp.GetPayloadJson()) > maxRuntimeMessageBytes {
		return fmt.Errorf("invalid runtime response size")
	}
	decoder := json.NewDecoder(bytes.NewReader(resp.GetPayloadJson()))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(result); err != nil {
		return fmt.Errorf("decode runtime candidate: %w", err)
	}
	return nil
}

// WithCollaborationAddress selects the private Node listener before serving.
func (c *Client) WithCollaborationAddress(address string) *Client {
	c.collaborationAddress = address
	return c
}

// CollaborationEndpoint returns server-owned routing information.
func (c *Client) CollaborationEndpoint() (string, string) { return c.collaborationAddress, c.token }
