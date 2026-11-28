package prompt_test

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/google/uuid"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
)

func TestEditorDraftPersistenceCASAndReplay(t *testing.T) {
	f := newPreferenceFixture(t)
	store := promptwire.ProvideDraftStore(f.db, nil)
	input := promptapp.DraftWrite{ProjectID: f.project, Key: uuid.New(), Draft: editorDraft(t)}
	created, err := store.SaveDraft(t.Context(), testPromptActor(f.actor), input)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := store.SaveDraft(t.Context(), testPromptActor(f.actor), input)
	if err != nil || created.DraftID != replay.DraftID {
		t.Fatal("create replay", err)
	}
	in := promptapp.DraftWrite{ProjectID: f.project, DraftID: created.DraftID, ExpectedRevision: 1, Key: uuid.New(), Draft: editorDraft(t)}
	in.Draft.LabelState.HighWater["image"] = 1
	in.Draft.LabelState.Allocations["removed"] = domain.LabelAllocation{LabelKind: "image", Ordinal: 1}
	saved, err := store.SaveDraft(t.Context(), testPromptActor(f.actor), in)
	if err != nil || saved.Revision != 2 || saved.DraftHash == created.DraftHash || saved.InputHash != created.InputHash {
		t.Fatal("metadata write", err, saved)
	}
	replay, err = store.SaveDraft(t.Context(), testPromptActor(f.actor), in)
	if err != nil || replay.Revision != 2 {
		t.Fatal("replay before CAS", err)
	}
	in.Draft.Document.Content[0].Content[0].Text = "another body"
	if _, err = store.SaveDraft(t.Context(), testPromptActor(f.actor), in); !errors.Is(err, promptapp.ErrIdempotencyConflict) {
		t.Fatal("changed body", err)
	}
	in.Key = uuid.New()
	if _, err = store.SaveDraft(t.Context(), testPromptActor(f.actor), in); !errors.Is(err, promptapp.ErrRevisionConflict) {
		t.Fatal("CAS", err)
	}
	in.ExpectedRevision = 2
	in.Draft = editorDraft(t)
	if _, err = store.SaveDraft(t.Context(), testPromptActor(f.actor), in); !errors.Is(err, domain.ErrLabelConflict) {
		t.Fatal("tombstones reclaimed", err)
	}
	actor := f.actor
	actor.ID = uuid.New()
	if _, err = store.ReadDraft(t.Context(), testPromptActor(actor), f.project, created.DraftID); err == nil {
		t.Fatal("other actor read private draft")
	}
	list, err := store.ListDrafts(t.Context(), testPromptActor(f.actor), f.project, "")
	if err != nil || len(list.Items) != 1 {
		t.Fatal("cross-device discovery", err)
	}
	if _, err := store.ReadDraft(t.Context(), testPromptActor(f.actor), uuid.New(), created.DraftID); !errors.Is(err, promptapp.ErrDraftNotFound) || !errors.Is(err, workspacesource.ErrProjectNotFound) {
		t.Fatalf("inaccessible project did not preserve the draft and project errors: %v", err)
	}
	wrongScope := testPromptActor(f.actor)
	wrongScope.ScopeID = uuid.New()
	if _, err := store.ReadDraft(t.Context(), wrongScope, f.project, created.DraftID); !errors.Is(err, promptapp.ErrDraftNotFound) || !errors.Is(err, workspacesource.ErrScopeNotFound) {
		t.Fatalf("inaccessible scope did not preserve the draft and scope errors: %v", err)
	}
}
func TestEditorDraftConcurrentWriters(t *testing.T) {
	f := newPreferenceFixture(t)
	store := promptwire.ProvideDraftStore(f.db, nil)
	created, err := store.SaveDraft(t.Context(), testPromptActor(f.actor), promptapp.DraftWrite{ProjectID: f.project, Key: uuid.New(), Draft: editorDraft(t)})
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, word := range []string{"甲", "乙"} {
		d := editorDraft(t)
		d.Document.Content[0].Content[0].Text = word
		wg.Go(func() {
			_, err := store.SaveDraft(t.Context(), testPromptActor(f.actor), promptapp.DraftWrite{ProjectID: f.project, DraftID: created.DraftID, ExpectedRevision: 1, Key: uuid.New(), Draft: d})
			results <- err
		})
	}
	wg.Wait()
	close(results)
	ok, conflict := 0, 0
	for err := range results {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, promptapp.ErrRevisionConflict):
			conflict++
		default:
			t.Fatal(err)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Fatal(ok, conflict)
	}
}

func TestEditorUploadRecoveryIsPrivateAndReauthorized(t *testing.T) {
	f := newPreferenceFixture(t)
	tx := f.db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() {
		if err := tx.Rollback().Error; err != nil {
			t.Error(err)
		}
	})
	f.db = tx
	store := promptwire.ProvideDraftStore(f.db, nil)
	attempt, asset, location := uuid.New(), uuid.New(), uuid.New()
	profile := "prompt-upload-" + uuid.NewString()
	key := "test/" + asset.String() + "/recovery.png"
	if err := f.db.Exec(`INSERT INTO media.storage_profile(id,provider,endpoint,signing_endpoint,region,bucket,addressing_style,resource_identity) VALUES(?,'cos','http://127.0.0.1','http://127.0.0.1','us-east-1','prompt-fixture','',?)`, profile, fmt.Sprintf("%x", sha256.Sum256([]byte(profile)))).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type) VALUES(?,?,'prompt-fixture',?,'accepted',50,repeat('a',64),'image/png')`, location, profile, key).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status) VALUES(?,?,'image','upload','ready',?,?,'recovery.png','image/png',50,repeat('a',64),'passed')`, asset, f.project, key, location).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Exec(`INSERT INTO media.upload_request(project_id,principal_id,request_key,sha256,file_name,byte_size,asset_id,response) VALUES(?,?,?,repeat('a',64),'recovery.png',50,?,'{}')`, f.project, f.actor.ID, attempt, asset).Error; err != nil {
		t.Fatal(err)
	}
	out, err := store.ResolveUpload(t.Context(), testPromptActor(f.actor), f.project, attempt)
	if err != nil || !out.Found || out.Source == nil || out.Source.SourceID != asset.String() {
		t.Fatal("recover original attempt", out, err)
	}
	out, err = store.ResolveUpload(t.Context(), testPromptActor(f.actor), f.project, uuid.New())
	if err != nil || out.Found {
		t.Fatal("unknown attempt must not guess", out, err)
	}
	other := f.actor
	other.ID = uuid.New()
	if out, err = store.ResolveUpload(t.Context(), testPromptActor(other), f.project, attempt); err == nil && out.Found {
		t.Fatal("exposed another actor's upload")
	}
	if err = f.db.Exec(`UPDATE media.media_asset SET is_delete=true WHERE id=?`, asset).Error; err != nil {
		t.Fatal(err)
	}
	out, err = store.ResolveUpload(t.Context(), testPromptActor(f.actor), f.project, attempt)
	if err != nil || out.Found {
		t.Fatal("deleted asset restored", out, err)
	}
}
