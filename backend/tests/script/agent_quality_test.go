package script_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	scripthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
)

func TestAgentQualityChecksBothAuthoritiesOnEveryRead(t *testing.T) {
	db, owner := scriptTestDB(t)
	principal, pid := scriptActorProject(t, owner)
	other, _ := scriptActorProject(t, owner)
	actor := scriptActor(principal)
	admin := false
	router := gin.New()
	scripthttp.RegisterQuality(router.Group(""), scriptStore(db), func(_ *gin.Context) (app.Actor, error) {
		if !admin {
			return app.Actor{}, app.ErrForbidden
		}
		return actor, nil
	})
	read := func() int {
		w := scriptHTTP(t, router, http.MethodGet, "/platform/agent-quality/projects/"+pid.String(), uuid.Nil, nil)
		if w.Code == 200 {
			var v app.ParsingQuality
			if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil || v.ProjectID != pid || v.VersionID != nil || v.Revision != 0 || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal(w.Body.String(), err)
			}
		}
		return w.Code
	}
	if got := read(); got != 403 {
		t.Fatal(got)
	}
	admin = true
	if got := read(); got != 200 {
		t.Fatal(got)
	}
	actor = scriptActor(other)
	if got := read(); got != 403 && got != 404 {
		t.Fatal(got)
	}
	actor = scriptActor(principal)
	actor.CredentialEpoch++
	if got := read(); got != 401 && got != 403 && got != 404 {
		t.Fatal(got)
	}
}
