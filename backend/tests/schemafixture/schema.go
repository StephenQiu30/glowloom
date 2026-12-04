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
	for _, module := range modules {
		file := filepath.Join(filepath.Dir(manifest), module)
		info, err := os.Lstat(file)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("schema module is not a regular file: %s", file)
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		sql.Write(data)
		sql.WriteByte('\n')
	}
	return []byte(sql.String()), nil
}
