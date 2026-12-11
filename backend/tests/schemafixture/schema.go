// Package schemafixture expands the psql manifest for tests that run through
// database/sql or inspect the complete schema as text.
package schemafixture

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var moduleInclude = regexp.MustCompile(`^\\ir (schema/[0-9]{2}-[a-z][a-z0-9-]*\.sql)$`)
var relativeInclude = regexp.MustCompile(`^\\ir ((?:[a-z0-9-]+/)*[a-z0-9-]+\.sql)$`)

// Modules validates and returns the ordered files relative to the manifest.
func Modules(manifest string) ([]string, error) {
	data, err := os.ReadFile(manifest)
	if err != nil {
		return nil, err
	}
	var modules []string
	seen := make(map[string]bool)
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "--") {
			continue
		}
		match := moduleInclude.FindStringSubmatch(line)
		if match == nil || seen[match[1]] {
			return nil, fmt.Errorf("invalid or repeated schema module in %s: %q", manifest, line)
		}
		seen[match[1]] = true
		modules = append(modules, match[1])
	}
	if len(modules) == 0 {
		return nil, fmt.Errorf("missing schema modules in %s", manifest)
	}
	return modules, nil
}

// Read returns the ordered SQL without psql-specific include commands.
func Read(manifest string) ([]byte, error) {
	modules, err := Modules(manifest)
	if err != nil {
		return nil, err
	}
	var sql strings.Builder
	active := make(map[string]bool)
	for _, module := range modules {
		if err := appendSQL(&sql, filepath.Join(filepath.Dir(manifest), module), active, nil); err != nil {
			return nil, err
		}
	}
	return []byte(sql.String()), nil
}

// Files returns the SQL files reached by a manifest, including the manifest itself.
func Files(manifest string) ([]string, error) {
	var sql strings.Builder
	var files []string
	seen := make(map[string]bool)
	err := appendSQL(&sql, filepath.Clean(manifest), make(map[string]bool), func(file string) {
		if !seen[file] {
			seen[file] = true
			files = append(files, file)
		}
	})
	return files, err
}

func appendSQL(sql *strings.Builder, file string, active map[string]bool, visit func(string)) error {
	if active[file] {
		return fmt.Errorf("schema include cycle: %s", file)
	}
	info, err := os.Lstat(file)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("schema module is not a regular file: %s", file)
	}
	if visit != nil {
		visit(file)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	active[file] = true
	defer delete(active, file)
	for _, line := range strings.SplitAfter(string(data), "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "\\ir ") {
			sql.WriteString(line)
			continue
		}
		match := relativeInclude.FindStringSubmatch(strings.TrimSpace(line))
		if match == nil {
			return fmt.Errorf("invalid relative schema module in %s: %q", file, line)
		}
		if err := appendSQL(sql, filepath.Join(filepath.Dir(file), match[1]), active, visit); err != nil {
			return err
		}
	}
	sql.WriteByte('\n')
	return nil
}
