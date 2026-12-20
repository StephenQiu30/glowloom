package gateway_test

import (
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"strings"
	"testing"
)

// TestGatewayPackageBoundaries enforces BeefTV-style single-responsibility boundaries:
//   - internal/gateway/... must never import internal/app, internal/agent, or legacy execution/catalog
//   - internal/gateway/model must stay pure (no gin, gorm, redis, net/http)
func TestGatewayPackageBoundaries(t *testing.T) {
	cmd := exec.CommandContext(t.Context(), "go", "list", "-json", "./...")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go list failed: %v\n%s", err, output)
	}
	const module = "github.com/StephenQiu30/glowloom-server/backend/"
	dec := json.NewDecoder(strings.NewReader(string(output)))
	for {
		var pkg struct {
			ImportPath string
			Imports    []string
		}
		if err := dec.Decode(&pkg); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			t.Fatal(err)
		}
		rel := strings.TrimPrefix(pkg.ImportPath, module)
		for _, imp := range pkg.Imports {
			if strings.HasPrefix(imp, module+"internal/app/") ||
				strings.HasPrefix(imp, module+"internal/agent/") ||
				strings.HasPrefix(imp, module+"internal/execution/catalog/") {
				t.Errorf("gateway boundary violation: %s imports forbidden package %s", rel, imp)
			}
			if rel == "internal/gateway/model" {
				for _, banned := range []string{"github.com/gin-gonic/gin", "gorm.io/", "github.com/redis/", "net/http"} {
					if strings.HasPrefix(imp, banned) {
						t.Errorf("gateway/model must remain framework-free: imports %s", imp)
					}
				}
			}
		}
	}
}
