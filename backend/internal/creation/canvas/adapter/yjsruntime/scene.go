package yjsruntime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"github.com/google/uuid"
	"google.golang.org/grpc/metadata"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

type sceneStream struct {
	stream canvaspb.CanvasRuntime_SyncSceneClient
	cancel context.CancelFunc
}

// OpenScene starts a private runtime stream. The socket never supplies the
// actor, canvas, epoch, graph or write access in the join envelope.
func (c *Client) OpenScene(ctx context.Context, state application.YjsState, actorID, clientID uuid.UUID) (application.SceneStream, error) {
	if c.target == "" || len(c.token) < 32 {
		return nil, errors.New("collaboration runtime not configured")
	}
	runtime, err := c.runtimeClient()
	if err != nil {
		return nil, err
	}
	auth := metadata.NewOutgoingContext(ctx, metadata.Pairs("authorization", "Bearer "+c.token))
	life, cancel := context.WithCancel(auth)
	socket, err := runtime.SyncScene(life)
	if err != nil {
		cancel()
		return nil, fmt.Errorf("open scene stream: %w", err)
	}
	join := &canvaspb.SceneJoin{
		SessionId: uuid.NewString(), CanvasId: state.DocumentID.String(), Epoch: state.Epoch.String(),
		ActorId: actorID.String(), ClientId: clientID.String(), Writable: state.Document.Permissions.Write,
		Snapshot: sceneSnapshot(state),
	}
	if err = socket.Send(&canvaspb.SceneRequest{Event: &canvaspb.SceneRequest_Join{Join: join}}); err != nil {
		cancel()
		return nil, fmt.Errorf("join scene: %w", err)
	}
	return &sceneStream{stream: socket, cancel: cancel}, nil
}

func sceneSnapshot(state application.YjsState) *canvaspb.SceneCommit {
	commit := sceneProjection(state.Document, state.CommitSeq)
	commit.Reset_ = true
	return commit
}

func sceneProjection(doc application.DocumentDTO, seq application.Revision) *canvaspb.SceneCommit {
	change := &canvaspb.SceneCommit{Sequence: strconv.FormatInt(int64(seq), 10)}
	for _, node := range doc.Nodes {
		shape := &canvaspb.SceneNode{Id: node.ID.String(), Kind: node.NodeType, X: node.X, Y: node.Y, Z: node.ZIndex}
		shape.Width, shape.Height = (domain.Node{NodeType: node.NodeType, Width: node.Width, Height: node.Height}).Footprint()
		change.Nodes = append(change.Nodes, shape)
	}
	for _, edge := range doc.Edges {
		change.Edges = append(change.Edges, &canvaspb.SceneEdge{Id: edge.ID.String(), Source: edge.SourceNodeID.String(), Target: edge.TargetNodeID.String()})
	}
	return change
}

func (s *sceneStream) Reset(state application.YjsState) error {
	return s.stream.Send(&canvaspb.SceneRequest{Event: &canvaspb.SceneRequest_Commit{Commit: sceneSnapshot(state)}})
}

func (s *sceneStream) SetWritable(writable bool) error {
	return s.stream.Send(&canvaspb.SceneRequest{Event: &canvaspb.SceneRequest_Access{Access: &canvaspb.SceneAccess{Writable: writable}}})
}

func (s *sceneStream) Commit(delta application.YjsDelta, push []byte) error {
	change := sceneProjection(delta.Document, delta.CommitSeq)
	change.AuthorPush = push
	for _, move := range delta.Positions {
		change.Positions = append(change.Positions, &canvaspb.ScenePosition{Id: move.ID.String(), X: move.After.X, Y: move.After.Y})
	}
	for _, id := range delta.RemovedNodes {
		change.RemovedNodes = append(change.RemovedNodes, id.String())
	}
	for _, id := range delta.RemovedEdges {
		change.RemovedEdges = append(change.RemovedEdges, id.String())
	}
	return s.stream.Send(&canvaspb.SceneRequest{Event: &canvaspb.SceneRequest_Commit{Commit: change}})
}

func (s *sceneStream) ClientFrame(frame []byte) error {
	if len(frame) == 0 || len(frame) > 2<<20 || frame[0] != '{' || !json.Valid(frame) {
		return errors.New("invalid scene frame")
	}
	return s.stream.Send(&canvaspb.SceneRequest{Event: &canvaspb.SceneRequest_ClientJson{ClientJson: frame}})
}

func (s *sceneStream) Receive() ([]byte, error) {
	packet, err := s.stream.Recv()
	if err != nil {
		return nil, fmt.Errorf("receive scene: %w", err)
	}
	if !json.Valid(packet.ServerJson) {
		return nil, errors.New("invalid scene response")
	}
	return packet.ServerJson, nil
}

func (s *sceneStream) Close() { s.cancel() }
