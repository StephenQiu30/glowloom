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
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

const maxRuntimeMessageBytes = 16 << 20

// Client has no credentials or addresses supplied by canvas clients.
type Client struct {
	target, token string
	mu            sync.Mutex
	conn          *grpc.ClientConn
	client        canvaspb.CanvasRuntimeClient
	closed        bool
}

// New constructs a private runtime client with bounded requests.
func New(base, token string) *Client {
	target, valid := strings.CutPrefix(strings.TrimSpace(base), "grpc://")
	if !valid {
		target = ""
	}
	return &Client{target: target, token: token}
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
	return c.call(ctx, "prepare", struct {
		application.YjsState
		UpdateID         string                `json:"updateId"`
		PayloadHash      string                `json:"payloadHash"`
		RestorationNodes []application.NodeDTO `json:"restorationNodes"`
		GuardBaseSeq     *application.Revision `json:"guardBaseSeq,omitempty"`
	}{state, update.UpdateID.String(), update.PayloadHash, state.RestorationNodes, guardBaseSeq}, update.Update)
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
	if c.target == "" || len(c.token) < 32 {
		return result, fmt.Errorf("collaboration runtime not configured")
	}
	body, err := json.Marshal(input)
	if err != nil {
		return result, err
	}
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	callCtx = metadata.NewOutgoingContext(callCtx, metadata.Pairs("authorization", "Bearer "+c.token))

	client, err := c.runtimeClient()
	if err != nil {
		return result, err
	}
	req := &canvaspb.ComputeRequest{PayloadJson: body, UpdateBytes: updateBytes}

	var resp *canvaspb.ComputeResponse
	switch action {
	case "initialize":
		resp, err = client.Initialize(callCtx, req)
	case "prepare":
		resp, err = client.Prepare(callCtx, req)
	case "rename":
		resp, err = client.Rename(callCtx, req)
	case "commands":
		resp, err = client.Commands(callCtx, req)
	default:
		return result, fmt.Errorf("unsupported collaboration action %q", action)
	}
	if err != nil {
		return result, fmt.Errorf("collaboration runtime unavailable: %w", err)
	}
	if resp.GetDefinitive() && resp.GetErrorCode() != "" {
		return result, &application.YjsRejection{Code: resp.GetErrorCode()}
	}
	if len(resp.GetPayloadJson()) > maxRuntimeMessageBytes {
		return result, fmt.Errorf("invalid runtime response size")
	}
	decoder := json.NewDecoder(bytes.NewReader(resp.GetPayloadJson()))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&result); err != nil {
		return result, fmt.Errorf("decode runtime candidate: %w", err)
	}
	return result, nil
}
