package providerhttp

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestMusicSigningFixedVector(t *testing.T) {
	// Independently calculated with Python hashlib/hmac from the official
	// canonical-request contract; these are synthetic credentials.
	body := []byte(`{"TaskID":"fixture-task"}`)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "https://open.volcengineapi.com/?Version=2024-08-12&Action=QuerySong", strings.NewReader(string(body)))
	if err != nil {
		t.Fatal(err)
	}
	signMusicRequest(req, body, "fixture-ak", "fixture-sk", time.Date(2026, 10, 29, 1, 2, 3, 0, time.UTC))
	want := "HMAC-SHA256 Credential=fixture-ak/20261029/cn-beijing/imagination/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=ed8c32047ddc72c28ff6697a0451da893a1245ff4b4cbf8feea705238ce4bf29"
	if req.Header.Get("Authorization") != want {
		t.Fatal("signature differs from fixed vector")
	}
}
