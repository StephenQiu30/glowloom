package aigateway_test

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestAdminOriginalPrice(t *testing.T) {
	p := domain.Price{Currency: "USD", Multiplier: "1.1", FX: "8"}
	got := aigateway.AdminPrice(p, []pg.MediaRate{{Metric: "output", Original: "30", Sale: "264"}, {Metric: "input", Original: "5", Sale: "44"}})
	if got != "输入 $5 / 输出 $30（每百万 Token） × 1.1 · 汇率 8" {
		t.Fatal(got)
	}
	p.Currency = "CNY"
	p.FX = "1"
	if got := aigateway.AdminPrice(p, []pg.MediaRate{{Metric: "video.reference.720p", Original: "42"}, {Metric: "video.output.720p", Original: "70"}}); got != "720p 无参考视频 ¥70/百万 Token × 1.1" {
		t.Fatal(got)
	}
}

func TestArkAudioPublishedRates(t *testing.T) {
	m := domain.Model{Price: domain.Price{MediaTariff: &domain.MediaTariff{Meter: domain.ArkAudioDuration}}}
	for _, metric := range []string{"audio.generation", "audio.video_dubbing", "audio.translation", "audio.separation"} {
		if !m.PublishesMediaMetric(metric) {
			t.Errorf("missing %s", metric)
		}
	}
	for _, metric := range []string{"audio.unknown", "image.output.0", "video.output.720p"} {
		if m.PublishesMediaMetric(metric) {
			t.Errorf("unexpected %s", metric)
		}
	}
}
