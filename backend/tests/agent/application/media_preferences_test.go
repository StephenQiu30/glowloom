package application_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type mediaCatalog struct{ models []catalog.ModelCatalogItem }

func (f mediaCatalog) ListModelsForProject(_ context.Context, _ identity.Principal, in catalog.ListModelsInput) (catalog.ModelCatalogPage, error) {
	var models []catalog.ModelCatalogItem
	for _, model := range f.models {
		if model.Capability == in.Capability && (in.ModelKey == "" || model.Key == in.ModelKey) {
			models = append(models, model)
		}
	}
	return catalog.ModelCatalogPage{Models: models}, nil
}

func TestResolveMediaPreferenceFromProjectCatalog(t *testing.T) {
	a := identity.Principal{ID: uuid.New(), OrgID: uuid.New()}
	pid, release := uuid.New(), uuid.New()
	valid := catalog.ModelCatalogItem{Key: "portrait", Capability: "image.generate", ReleaseID: release,
		ModelAvailability: catalog.ModelAvailability{Available: true, ReleaseID: release, ModeAvailability: []catalog.ModeAvailability{{Mode: "text2image", Available: true}, {Mode: "image2image", Available: false}}},
		CurrentVersion:    &catalog.ModelCatalogVersion{ID: release, Modes: []string{"text2image", "image2image"}, ParamSchema: json.RawMessage(`[{"field":"aspect_ratio","type":"string","enum":["9:16","1:1"]},{"field":"quality","type":"string","enum":["high"],"for_modes":["image2image"]}]`)}}
	unavailable := valid
	unavailable.Key = "offline"
	unavailable.Available = false
	reader := mediaCatalog{[]catalog.ModelCatalogItem{unavailable, valid}}
	for _, tc := range []struct {
		name             string
		pref             domain.MediaPreference
		plannerKey, mode string
		ok               bool
	}{
		{"intelligent choice", domain.MediaPreference{}, "", "text2image", true},
		{"manual choice supersedes planner", domain.MediaPreference{ModelKey: "portrait", ReleaseID: release, Params: map[string]string{"aspect_ratio": "9:16"}}, "offline", "text2image", true},
		{"params without model", domain.MediaPreference{Params: map[string]string{"aspect_ratio": "9:16"}}, "", "text2image", true},
		{"wrong release", domain.MediaPreference{ModelKey: "portrait", ReleaseID: uuid.New()}, "", "text2image", false},
		{"unavailable mode", domain.MediaPreference{}, "portrait", "image2image", false},
		{"planner invented model", domain.MediaPreference{}, "missing", "text2image", false},
		{"invalid ratio", domain.MediaPreference{Params: map[string]string{"aspect_ratio": "2:7"}}, "", "text2image", false},
		{"mode specific option", domain.MediaPreference{Params: map[string]string{"quality": "high"}}, "", "text2image", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			model, err := application.ResolveMediaPreference(t.Context(), reader, a, pid, "image.generate", tc.mode, tc.plannerKey, tc.pref)
			if tc.ok && (err != nil || model.ReleaseID != release || model.Key != valid.Key) || !tc.ok && !errors.Is(err, domain.ErrUnavailable) {
				t.Fatalf("model %v err %v", model.Key, err)
			}
		})
	}
}

func TestDecodeAndApplyMediaPreferences(t *testing.T) {
	release := uuid.New()
	raw := json.RawMessage(`{"image":{"model_key":"portrait","release_id":"` + release.String() + `","params":{"aspect_ratio":"9:16","quality":"high"}}}`)
	preferences, err := domain.DecodeMediaPreferences(raw)
	if err != nil {
		t.Fatal(err)
	}
	params, err := preferences.Image.ApplyParams(json.RawMessage(`{"aspect_ratio":"1:1","ratio":"16:9","seed":9811023456789003}`))
	var got map[string]json.RawMessage
	if err != nil || json.Unmarshal(params, &got) != nil || string(got["aspect_ratio"]) != `"9:16"` || len(got["ratio"]) != 0 || string(got["quality"]) != `"high"` || string(got["seed"]) != "9811023456789003" {
		t.Fatalf("params %s err %v", params, err)
	}
	for _, malformed := range []string{`null`, `{"audio":{}}`, `{"image":{"model_key":"m"}}`, `{"image":{"release_id":"` + release.String() + `"}}`, `{"video":{"params":{"seed":"2"}}}`, `{"video":{"params":{"quality":3}}}`, `{"image":{"params":{"ratio":"4:3","aspect_ratio":"1:1"}}}`} {
		if _, err := domain.DecodeMediaPreferences(json.RawMessage(malformed)); !errors.Is(err, domain.ErrInvalid) {
			t.Fatalf("accepted malformed preferences %s", malformed)
		}
	}
}
