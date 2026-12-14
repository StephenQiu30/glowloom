package boundaries_test

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The offline cutover and Canvas server are the only assemblies outside the
// Canvas adapter that can issue SQL against the document store.
func TestCanvasSQLStaysWithOwner(t *testing.T) {
	root := filepath.Join(serviceLayoutRoot(t), "internal")
	direct := regexp.MustCompile(`(?i)\b(from|join|into|update|truncate|references|table)\s+"?canvas"?\s*\.`)
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		switch filepath.ToSlash(rel) {
		case "creation/canvas", "app/canvas", "app/canvascutover", "gen":
			return filepath.SkipDir
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if direct.Match(src) {
			t.Errorf("%s directly accesses the Canvas schema", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
