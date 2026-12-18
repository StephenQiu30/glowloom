package boundaries_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"
)

// This enforces the project's dependency direction, not a Go-mandated directory template.
func TestInternalPackageDependencyDirection(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "go", "list", "-json", "./...")
	cmd.Dir = serviceLayoutRoot(t)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("inspect package layers: %v\n%s", err, output)
	}
	const module = "github.com/StephenQiu30/glowloom-server/backend/"
	decoder := json.NewDecoder(strings.NewReader(string(output)))
	var checkedInner, checkedInfra int
	imports := make(moduleGraph)
	for {
		var pkg struct {
			ImportPath string
			Imports    []string
		}
		if err := decoder.Decode(&pkg); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			t.Fatal(err)
		}
		source := strings.TrimPrefix(pkg.ImportPath, module)
		parts := strings.Split(source, "/")
		domain := slices.Contains(parts, "domain")
		inner := domain || slices.Contains(parts, "application")
		infra := strings.HasPrefix(source, "internal/infra/")
		if inner {
			checkedInner++
		}
		if infra {
			checkedInfra++
		}
		for _, dependency := range pkg.Imports {
			if strings.HasPrefix(source, "internal/") && (strings.HasPrefix(dependency, "github.com/openai/openai-go/") ||
				strings.HasPrefix(dependency, "github.com/anthropics/anthropic-sdk-go/")) {
				t.Errorf("supplier SDK calls belong to the Agent gateway: %s -> %s", source, dependency)
			}
			if inner && isAdapterDependency(dependency) {
				t.Errorf("application and domain must receive framework-free contracts: %s -> %s", source, dependency)
			}
			if !strings.HasPrefix(dependency, module) {
				continue
			}
			target := strings.TrimPrefix(dependency, module)
			imports.add(source, target)
			if infra && !strings.HasPrefix(target, "internal/infra/") && !strings.HasPrefix(target, "internal/platform/") {
				t.Errorf("infrastructure imports a business or composition package: %s -> %s", source, target)
			}
			if strings.HasPrefix(source, "internal/creation/script/") && strings.HasPrefix(target, "internal/creation/document/") {
				t.Errorf("script must receive document extraction from composition: %s -> %s", source, target)
			}
			if strings.HasPrefix(source, "internal/creation/prompt/") && strings.HasPrefix(target, "internal/creation/canvas/") {
				t.Errorf("prompt must receive canvas input reads from composition: %s -> %s", source, target)
			}
			if internalModule(source) == "creation/prompt" && (internalModule(target) == "creation/bible" || internalModule(target) == "media") {
				t.Errorf("prompt must receive legacy subject and media references from composition: %s -> %s", source, target)
			}
			if internalModule(source) == "creation/canvas" && strings.HasPrefix(target, "internal/creation/prompt/adapter/") {
				t.Errorf("canvas may validate prompt sources through the application contract: %s -> %s", source, target)
			}
			if strings.HasPrefix(source, "internal/execution/catalog/") && strings.HasPrefix(target, "internal/execution/operation/") {
				t.Errorf("catalog must receive provider probe transport from composition: %s -> %s", source, target)
			}
			if internalModule(source) == "execution/operation" && strings.HasPrefix(target, "internal/creation/canvas/") {
				t.Errorf("operation must receive saved canvas source facts from composition: %s -> %s", source, target)
			}
			if internalModule(source) == "media" && strings.HasPrefix(target, "internal/creation/script/") {
				t.Errorf("media must receive script object removal authorization from composition: %s -> %s", source, target)
			}
			if internalModule(source) == "media" && strings.HasPrefix(target, "internal/execution/operation/") {
				t.Errorf("media must receive operation persistence and verified staged artifacts from composition: %s -> %s", source, target)
			}
			if internalModule(source) == "media" && internalModule(target) == "media/mediatool" {
				t.Errorf("media must receive media tool storage policy from composition: %s -> %s", source, target)
			}
			switch internalModule(source) {
			case "creation/canvas", "creation/prompt", "execution/operation", "media", "media/mediatool":
				if strings.HasPrefix(target, "internal/creation/workspace/") {
					t.Errorf("project scope and authorization must be provided by composition: %s -> %s", source, target)
				}
			}
			if !inner {
				continue
			}
			layers := strings.Split(target, "/")
			outer := slices.Contains(layers, "adapter") || strings.HasPrefix(target, "internal/app/")
			if domain {
				outer = outer || slices.Contains(layers, "application") || strings.HasPrefix(target, "internal/gen/")
			}
			if outer {
				t.Errorf("inner package imports an outer layer: %s -> %s", source, target)
			}
		}
	}
	if checkedInner == 0 || checkedInfra == 0 {
		t.Fatalf("expected inner and infrastructure packages, checked %d and %d", checkedInner, checkedInfra)
	}
	checkModuleCycles(t, imports)
}

// Keep persistence, transport and queue clients at adapter boundaries.
func isAdapterDependency(path string) bool {
	for _, prefix := range []string{
		"github.com/gin-gonic/gin", "gorm.io", "database/sql", "github.com/jackc/pgx",
		"github.com/lib/pq", "github.com/redis/go-redis", "google.golang.org/grpc",
		"github.com/segmentio/kafka-go", "github.com/twmb/franz-go", "go.temporal.io/sdk",
	} {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return true
		}
	}
	return false
}
