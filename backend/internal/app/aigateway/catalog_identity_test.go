package aigateway

import (
	"testing"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
)

func TestPresetModelIdentity(t *testing.T) {
	const upstream = "doubao-seedance-2-0-mini-260615"
	for published, want := range map[string]string{upstream: "Seedance 2.0 Mini", "工作室视频": "工作室视频"} {
		item := catalog.ModelCatalogItem{Key: published, DisplayName: published, ProviderName: "AI网关", ProviderAdapterKey: "media"}
		applyPresetIdentity(&item, upstream, "Seedance 2.0 Mini", "volcengine_ark", "火山方舟")
		if item.Key != published || item.DisplayName != want || item.ProviderAdapterKey != "volcengine_ark" || item.ProviderName != "火山方舟" {
			t.Errorf("unexpected identity: %s %s %s %s", item.Key, item.DisplayName, item.ProviderAdapterKey, item.ProviderName)
		}
	}
}
