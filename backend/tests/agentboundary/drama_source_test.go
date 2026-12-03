package agentboundary_test

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	scriptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediapg "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

const sceneStorageProfile = "agent-script-fixture"
const sceneStorageEndpoint = "http://127.0.0.1:3"
const sceneStorageBucket = "agent-script"

// The private object backend stores actual authored bytes in the test directory.
type sceneObjects string

func (p sceneObjects) GetObject(_ context.Context, f scriptdomain.ObjectFact) (io.ReadCloser, error) {
	file, err := os.Open(filepath.Join(string(p), f.LocationID.String()))
	if os.IsNotExist(err) {
		return nil, script.ErrObjectMissing
	}
	return file, err
}
func (p sceneObjects) PutObjectIfAbsent(_ context.Context, f scriptdomain.ObjectFact, r io.Reader) error {
	file, err := os.OpenFile(filepath.Join(string(p), f.LocationID.String()), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if os.IsExist(err) {
		return script.ErrObjectExists
	}
	if err != nil {
		return err
	}
	_, err = io.Copy(file, r)
	closed := file.Close()
	if err != nil {
		return err
	}
	return closed
}
func (p sceneObjects) RemoveObject(_ context.Context, f scriptdomain.ObjectFact) error {
	return os.Remove(filepath.Join(string(p), f.LocationID.String()))
}

func sceneScriptStore(t *testing.T, db, admin *gorm.DB) (sceneObjects, *scriptpg.SourceStore) {
	t.Helper()
	profile := sceneStorageProfile
	require.NoError(t, mediapg.NewStorageRoutes(admin).RegisterProfiles(t.Context(), []media.StorageProfile{{ID: profile, Provider: "cos", Endpoint: sceneStorageEndpoint, SigningEndpoint: sceneStorageEndpoint, Region: "us-east-1", Bucket: sceneStorageBucket}}))
	require.NoError(t, admin.Exec("INSERT INTO media.storage_route(singleton,revision,profile_id) VALUES(1,1,?) ON CONFLICT(singleton) DO UPDATE SET profile_id=EXCLUDED.profile_id", profile).Error)
	objects := sceneObjects(t.TempDir())
	store := scriptpg.NewSourceStore(db, func(tx *gorm.DB) script.ProjectAccess {
		return scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(tx))
	}).WithObjectLocations(scriptwire.ProvideScriptObjectLocations).WithPublicationAuthorization(scriptwire.ProvideSourcePublicationAuthorization)
	return objects, store
}

func sceneSource(t *testing.T, db, admin *gorm.DB, actor identity.Principal, project uuid.UUID) (sceneObjects, map[string]any) {
	t.Helper()
	objects, store := sceneScriptStore(t, db, admin)
	rich := scriptdomain.RichDocument{Type: "doc", Content: []scriptdomain.RichDocument{{Type: "paragraph", Content: []scriptdomain.RichDocument{{Type: "text", Text: "🚂玻璃窗反光。隔壁场的秘密。"}}}}}
	out, err := script.NewSourceService(store, objects, time.Now).Write(t.Context(), scriptwire.Actor(actor), script.SourceCommand{ProjectID: project, Key: uuid.New(), RequestID: uuid.New(), RightsConfirmed: true, Action: "create", Sources: []script.SourceInput{{Kind: "chapter", Title: "站台告别", Status: "draft", Document: rich}}})
	require.NoError(t, err)
	require.Len(t, out.Mappings, 1)
	return objects, map[string]any{"version_id": out.VersionID, "source_id": out.Mappings[0].NewSourceID, "lineage_id": out.Mappings[0].LineageID, "start": 1, "end": 6}
}
