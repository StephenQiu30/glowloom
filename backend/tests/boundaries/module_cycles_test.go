package boundaries_test

import (
	"strings"
	"testing"
)

type moduleGraph map[string]map[string]bool

func internalModule(pkg string) string {
	if !strings.HasPrefix(pkg, "internal/") {
		return ""
	}
	parts := strings.Split(strings.TrimPrefix(pkg, "internal/"), "/")
	if len(parts) > 1 && (parts[0] == "creation" || parts[0] == "execution" ||
		(parts[0] == "media" && parts[1] == "mediatool")) {
		return parts[0] + "/" + parts[1]
	}
	return parts[0]
}

func (g moduleGraph) add(source, target string) {
	from, to := internalModule(source), internalModule(target)
	if from == "" || to == "" || from == to {
		return
	}
	if g[from] == nil {
		g[from] = make(map[string]bool)
	}
	g[from][to] = true
}

func (g moduleGraph) reaches(from, to string, seen map[string]bool) bool {
	if from == to {
		return true
	}
	if seen[from] {
		return false
	}
	seen[from] = true
	for next := range g[from] {
		if g.reaches(next, to, seen) {
			return true
		}
	}
	return false
}

func checkModuleCycles(t *testing.T, imports moduleGraph) {
	t.Helper()
	for from, targets := range imports {
		for to := range targets {
			if imports.reaches(to, from, make(map[string]bool)) {
				t.Errorf("cyclic module dependency: %s -> %s", from, to)
			}
		}
	}
}
