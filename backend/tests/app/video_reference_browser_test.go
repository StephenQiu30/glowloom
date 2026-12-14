package app_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/storageoperator"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
)

// Only the isolated Canvas database contains these nodes. A Backend lookup
// cannot satisfy editor recovery, and a stale write cannot pass the reload.
func seedVideoReference(t *testing.T, backend, target *gorm.DB, main, owner uuid.UUID) (uuid.UUID, uuid.UUID) {
	t.Helper()
	var project uuid.UUID
	require.NoError(t, target.Raw("SELECT project_id FROM canvas.document WHERE id=?", main).Row().Scan(&project))
	cfg := businessUnitStorage(t)
	env, err := storageoperator.Configuration(*cfg)
	require.NoError(t, err)
	_, err = pgmedia.NewStorageRoutes(backend).ApplyEnvironment(t.Context(), env)
	require.NoError(t, err)
	asset, location := uuid.New(), uuid.New()
	key := "projects/" + project.String() + "/image/2026/12/" + asset.String() + ".png"
	require.NoError(t, backend.Exec("INSERT INTO media.object_location(id,profile_id,bucket,object_key,state) VALUES(?,?,?,?,'accepted')", location, cfg.DefaultWriteProfile, cfg.Profiles[cfg.DefaultWriteProfile].Bucket, key).Error)
	require.NoError(t, backend.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,width,height,moderation_status)
 VALUES(?,?,'image','upload','ready',?,?,'reference.png','image/png',16,1,1,'passed')`, asset, project, key, location).Error)
	doc, image, video, edge := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	input := prompt.NewTextDraft("")
	input.References = []prompt.Reference{{ID: edge.String(), Source: prompt.ReferenceSource{Kind: "media", SourceID: asset.String(), SourceVersion: "1"}, Role: "reference_image", MediaKind: "image", BindingGeneration: 1}}
	input.LabelState.Allocations[edge.String()] = prompt.LabelAllocation{LabelKind: "image", Ordinal: 1}
	input.LabelState.HighWater["image"] = 1
	input.Document.Content[0].Content = []prompt.Inline{{Type: "reference", Attrs: &prompt.ReferenceAttrs{ReferenceID: edge.String()}}}
	require.NoError(t, input.Validate())
	draft, err := json.Marshal(canvas.Draft{Composer: &input})
	require.NoError(t, err)
	tx := target.Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()
	require.NoError(t, tx.Exec(`INSERT INTO canvas.document(id,project_id,name,viewport) VALUES(?,?,?, '{"x":0,"y":0,"zoom":1}')`, doc, project, "连线回归 "+doc.String()).Error)
	require.NoError(t, tx.Exec(`INSERT INTO canvas.node(id,document_id,title,node_type,node_action,ref_type,ref_id,config,x,y,width,height)
 VALUES(?,?,'错连图片','image','resource','media_asset',?,jsonb_build_object('editor',jsonb_build_object('schemaVersion',1,'files',jsonb_build_array(jsonb_build_object('referenceKey','image-file','fileId',?::text,'version','1','purpose','CONTENT')))),100,200,320,180)`, image, doc, asset, asset.String()).Error)
	require.NoError(t, tx.Exec(`INSERT INTO canvas.node(id,document_id,title,node_type,node_action,input_revision,config,x,y,width,height)
 VALUES(?,?,'视频回归','video','resource',1,jsonb_build_object('editor','{"schemaVersion":1}'::jsonb,'draft',?::jsonb),540,200,320,180)`, video, doc, string(draft)).Error)
	require.NoError(t, tx.Exec("INSERT INTO canvas.node_input(node_id,input_revision,draft,created_by) VALUES(?,1,?::jsonb,?)", video, string(draft), owner).Error)
	require.NoError(t, tx.Exec(`INSERT INTO canvas.edge(id,document_id,edge_type,source_node_id,target_node_id,binding)
 VALUES(?,?,'annotation',?,?,'{"order":0,"binding":{"kind":"FILE_REFERENCE","referenceKey":"image-file"},"purpose":"REFERENCE_IMAGE","toPortId":"reference_images","fromPortId":"image","schemaVersion":1}')`, edge, doc, image, video).Error)
	require.NoError(t, tx.Commit().Error)
	return doc, video
}
