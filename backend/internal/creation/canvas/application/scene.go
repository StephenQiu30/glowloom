package application

import (
	"context"
	"errors"

	"github.com/google/uuid"
)

// SceneStream binds an authenticated connection to a single document epoch.
// Browser messages and accepted business revisions use distinct input methods.
type SceneStream interface {
	Reset(YjsState) error
	Commit(YjsDelta, []byte) error
	SetWritable(bool) error
	ClientFrame([]byte) error
	Receive() ([]byte, error)
	Close()
}

type sceneRuntime interface {
	OpenScene(context.Context, YjsState, uuid.UUID, uuid.UUID) (SceneStream, error)
}

// OpenScene must be called with the effective permissions of an authorized snapshot.
func (s *YjsService) OpenScene(ctx context.Context, state YjsState, actorID, clientID uuid.UUID) (SceneStream, error) {
	runtime, ok := s.runtime.(sceneRuntime)
	if !ok || actorID == uuid.Nil || clientID == uuid.Nil || state.Epoch == uuid.Nil || state.Document.ID == uuid.Nil || state.Document.ID != state.DocumentID || !state.Document.Permissions.Read {
		return nil, errors.New("authorized scene snapshot required")
	}
	return runtime.OpenScene(ctx, state, actorID, clientID)
}
