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
	// Existing direct imports that participate in domain-level cycles. The Go
	// package graph is acyclic. Remove entries as ownership boundaries improve.
	existing := moduleGraph{
		"creation/canvas":     {"creation/prompt": true, "creation/workspace": true, "media": true},
		"creation/prompt":     {"creation/canvas": true, "creation/workspace": true},
		"creation/script":     {"creation/workspace": true, "media": true},
		"creation/subject":    {"creation/workspace": true, "execution/catalog": true, "execution/operation": true, "media": true},
		"creation/workspace":  {"creation/canvas": true, "execution/catalog": true, "media": true},
		"execution/catalog":   {"creation/subject": true, "execution/operation": true},
		"execution/operation": {"creation/canvas": true, "creation/prompt": true, "creation/workspace": true, "execution/catalog": true, "media": true},
		"media":               {"creation/script": true, "creation/workspace": true, "execution/operation": true, "media/mediatool": true},
		"media/mediatool":     {"creation/canvas": true, "creation/workspace": true, "media": true},
	}

	for from, targets := range imports {
		for to := range targets {
			if imports.reaches(to, from, make(map[string]bool)) && !existing[from][to] {
				t.Errorf("new cyclic module dependency: %s -> %s", from, to)
			}
		}
	}
	for from, targets := range existing {
		for to := range targets {
			if !imports[from][to] || !imports.reaches(to, from, make(map[string]bool)) {
				t.Errorf("remove resolved module dependency from the baseline: %s -> %s", from, to)
			}
		}
	}
}
