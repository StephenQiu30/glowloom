package deployment_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"testing"
)

func readProjectJSON(t *testing.T, service, file string, dst any) {
	t.Helper()
	path := filepath.Join(repoRoot(t), service, file)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, dst); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

// Each service builds from its own Docker context. Compare the public developer
// contract without creating dependencies on another package's local files.
func TestProjectToolchainContract(t *testing.T) {
	var manager, generator string
	var nestFormat map[string]any
	pinned := regexp.MustCompile(`^pnpm@[0-9]+\.[0-9]+\.[0-9]+$`)
	for _, service := range []string{"agent", "canvas", "frontend", "workspace"} {
		var pkg struct {
			PackageManager  string
			Engines         map[string]string
			Scripts         map[string]string
			DevDependencies map[string]string
		}
		readProjectJSON(t, service, "package.json", &pkg)
		if manager == "" {
			manager = pkg.PackageManager
		}
		if !pinned.MatchString(pkg.PackageManager) || pkg.PackageManager != manager || pkg.Engines["node"] != ">=24 <25" {
			t.Errorf("%s: expected Node 24 and the same pinned pnpm version, got %s %s", service, pkg.Engines["node"], pkg.PackageManager)
		}
		for _, command := range []string{"dev", "build", "start", "lint", "typecheck", "format:check", "test"} {
			if pkg.Scripts[command] == "" {
				t.Errorf("%s: missing pnpm %s", service, command)
			}
		}
		var config struct{ CompilerOptions map[string]any }
		readProjectJSON(t, service, "tsconfig.json", &config)
		opts := config.CompilerOptions
		if opts["strict"] != true {
			t.Errorf("%s: TypeScript strict mode is required", service)
		}
		if service != "agent" && service != "canvas" {
			continue
		}
		for _, key := range []string{"noUncheckedIndexedAccess", "exactOptionalPropertyTypes", "noEmitOnError", "verbatimModuleSyntax", "experimentalDecorators", "emitDecoratorMetadata"} {
			if opts[key] != true {
				t.Errorf("%s: compiler option %s must be enabled", service, key)
			}
		}
		if opts["module"] != "NodeNext" || opts["moduleResolution"] != "NodeNext" {
			t.Errorf("%s: expected NodeNext module resolution", service)
		}
		if service == "agent" {
			if pkg.Scripts["proto:generate"] != "" || pkg.DevDependencies["ts-proto"] != "" {
				t.Errorf("agent: gRPC/proto toolchain must not remain after HTTP+SSE migration")
			}
		} else {
			if pkg.Scripts["proto:generate"] == "" {
				t.Errorf("%s: expected proto:generate", service)
			}
			version := pkg.DevDependencies["ts-proto"]
			if generator == "" {
				generator = version
			}
			if version != generator || !regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`).MatchString(version) {
				t.Errorf("%s: pin valid ts-proto version", service)
			}
		}
		var style map[string]any
		readProjectJSON(t, service, ".prettierrc.json", &style)
		if nestFormat == nil {
			nestFormat = style
		}
		if !reflect.DeepEqual(nestFormat, style) {
			t.Errorf("%s: inconsistent NestJS Prettier rules", service)
		}
	}
}
