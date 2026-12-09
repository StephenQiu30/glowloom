// Package yjsruntime calls the private JavaScript candidate runtime over gRPC.
package yjsruntime

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

const maxRuntimeMessageBytes = 16 << 20

// Client has no credentials or addresses supplied by canvas clients.
type Client struct {
	target, token string
}

// New constructs a private runtime client with bounded requests.
func New(base, token string) *Client {
	target, valid := strings.CutPrefix(strings.TrimSpace(base), "grpc://")
	if !valid {
		target = ""
	}
	return &Client{target: target, token: token}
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

	conn, err := grpc.NewClient(
		c.target,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultCallOptions(
			grpc.MaxCallRecvMsgSize(maxRuntimeMessageBytes),
			grpc.MaxCallSendMsgSize(maxRuntimeMessageBytes),
		),
	)
	if err != nil {
		return result, fmt.Errorf("connect collaboration runtime: %w", err)
	}
	defer func() { _ = conn.Close() }()

	client := canvaspb.NewCanvasRuntimeClient(conn)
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
