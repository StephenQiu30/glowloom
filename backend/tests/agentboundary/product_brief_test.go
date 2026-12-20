package agentboundary_test

import (
	"encoding/json"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	projecthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func productSource(t *testing.T, db *gorm.DB, actor identity.Principal) uuid.UUID {
	t.Helper()
	id := uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,description,aspect_ratio,style_type)
 VALUES(?,?,?,?,'专属商品资料','未公开售价 IX-8876.22','16:9','realistic')`, id, actor.OrgID, actor.ID, actor.ScopeID).Error)
	return id
}
func productInput(image uuid.UUID) app.ProductBriefInput {
	return app.ProductBriefInput{RequestID: uuid.New(), SKU: "HO-28", Name: "山涧水杯", Packaging: "靛蓝纸盒", BrandColor: "#2c335e", ApprovedClaims: []string{"容量 420 毫升", "随附便携提绳"}, ImageID: image, ImageRevision: 1}
}
func productPath(project uuid.UUID) string {
	return "/api/projects/" + project.String() + "/product-briefs"
}

func TestProductPlacementScopesAndWithdrawals(t *testing.T) {
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	source := productSource(t, env.db, actor)
	_, foreign := agentfixture.CreationProject(t, env.db)
	catalog := agentwire.Products(agentfixture.BusinessDatabase(t, env.adminURL))
	router := gin.New()
	projecthttp.RegisterProducts(router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) }), catalog)
	server := httptest.NewServer(router)
	defer server.Close()
	call := func(method, url string, body any, status int) []byte {
		t.Helper()
		return requestJSON(t, server.Client(), method, server.URL+url, body, nil, status)
	}
	registry, profile := episodeObjects(t, env)
	original := studioImage(t, env.db, registry, profile, source, 0, "保密包装.png")
	other := studioImage(t, env.db, registry, profile, project, 1, "礼盒.png")
	same := studioImage(t, env.db, registry, profile, project, 0, "标准盒.png")
	create := productInput(original)
	src, dst := productPath(source), productPath(project)
	call("POST", src, map[string]any{"supplier_price": 42}, 422)
	bad := create
	bad.ApprovedClaims = []string{"x", " x "}
	call("POST", src, bad, 422)
	var results [2]app.ProductBrief
	var failures [2]error
	var wg sync.WaitGroup
	for i := range results {
		wg.Add(1)
		go func() { defer wg.Done(); results[i], failures[i] = catalog.Create(t.Context(), actor, source, create) }()
	}
	wg.Wait()
	for _, err := range failures {
		require.NoError(t, err)
	}
	require.Equal(t, results[0], results[1])
	originalView := results[0]
	require.Equal(t, "#2C335E", originalView.BrandColor)
	require.Equal(t, create.ApprovedClaims, originalView.ApprovedClaims)
	require.NotEqual(t, uuid.Nil, originalView.ID)
	var replay app.ProductBrief
	require.NoError(t, json.Unmarshal(call("POST", src, create, 200), &replay))
	require.Equal(t, originalView, replay)
	bad = create
	bad.SKU = "OTHER"
	call("POST", src, bad, 409)
	share := app.ProductShare{RequestID: uuid.New(), TargetProjectID: project, ImageID: other, ImageRevision: 1}
	base := src + "/" + originalView.ID.String() + "/placements"
	require.JSONEq(t, "[]", string(call("GET", dst, nil, 200)))
	call("POST", base, share, 409)
	share.ImageID = original
	call("POST", base, share, 409)
	share.ImageID = same
	share.TargetProjectID = foreign
	call("POST", base, share, 404)
	share.TargetProjectID = project
	var placement app.ProductPlacement
	require.NoError(t, json.Unmarshal(call("POST", base, share, 200), &placement))
	require.Equal(t, project, placement.ProjectID)
	require.NotEqual(t, originalView.ID, placement.ID)
	require.NoError(t, json.Unmarshal(call("POST", base, share, 200), &placement))
	require.Contains(t, string(call("GET", base, nil, 200)), placement.ID.String())
	var access []app.ProductBrief
	body := call("GET", dst, nil, 200)
	for _, private := range []string{source.String(), original.String(), originalView.ID.String(), "IX-8876", "image_sha256", "object_key"} {
		require.NotContains(t, string(body), private)
	}
	require.NoError(t, json.Unmarshal(body, &access))
	require.Len(t, access, 1)
	require.True(t, access[0].Shared)
	require.Equal(t, same, access[0].ImageID)
	call("POST", dst+"/"+placement.ID.String()+"/placements", app.ProductShare{RequestID: uuid.New(), TargetProjectID: source, ImageID: original, ImageRevision: 1}, 404)
	path := base + "/" + placement.ID.String() + "/withdraw"
	call("POST", path, nil, 204)
	call("POST", path, nil, 204)
	call("POST", base, share, 404)
	require.JSONEq(t, "[]", string(call("GET", dst, nil, 200)))
	share.RequestID = uuid.New()
	call("POST", base, share, 200)
	require.NoError(t, env.db.Exec("UPDATE media.media_asset SET revision=revision+1 WHERE id=?", same).Error)
	require.JSONEq(t, "[]", string(call("GET", dst, nil, 200)))
	call("POST", base+"/"+originalView.ID.String()+"/withdraw", nil, 204)
	call("POST", src, create, 404)
	require.JSONEq(t, "[]", string(call("GET", src, nil, 200)))
	require.JSONEq(t, "[]", string(call("GET", base, nil, 200)))
}
