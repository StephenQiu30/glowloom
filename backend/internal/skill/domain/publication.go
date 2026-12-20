package domain

import (
	"encoding/json"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"
)

var publishedVersion = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)
var declaredTool = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,79}$`)

// ValidatePublication narrows a private import to the declarative subset. A
// method can request a subset of host tools, never register a provider or hook.
func (p *SkillPackage) ValidatePublication() error {
	if !publishedVersion.MatchString(p.Version) {
		return ErrSkillMetadata
	}
	body := strings.SplitN(strings.ReplaceAll(p.SkillMD, "\r\n", "\n"), "\n---\n", 2)
	if len(body) != 2 || !strings.HasPrefix(body[0], "---\n") {
		return ErrSkillMetadata
	}
	var meta struct {
		Name        string    `yaml:"name"`
		Description string    `yaml:"description"`
		Allowed     yaml.Node `yaml:"allowed-tools"`
	}
	d := yaml.NewDecoder(strings.NewReader(strings.TrimPrefix(body[0], "---\n")))
	d.KnownFields(true)
	if d.Decode(&meta) != nil || meta.Name != p.Name || meta.Description != p.Description {
		return ErrSkillMetadata
	}
	var tools []string
	switch meta.Allowed.Kind {
	case 0:
	case yaml.ScalarNode:
		if meta.Allowed.Tag != "!!str" {
			return ErrSkillMetadata
		}
		tools = strings.Fields(meta.Allowed.Value)
	case yaml.SequenceNode:
		for _, item := range meta.Allowed.Content {
			if item.Kind != yaml.ScalarNode || item.Tag != "!!str" {
				return ErrSkillMetadata
			}
			tools = append(tools, item.Value)
		}
	default:
		return ErrSkillMetadata
	}
	seen := map[string]bool{}
	for _, name := range tools {
		if !declaredTool.MatchString(name) || seen[name] || len(seen) >= 32 {
			return ErrSkillMetadata
		}
		seen[name] = true
	}
	for file, content := range p.Resources {
		if (!strings.HasPrefix(file, "references/") && !strings.HasPrefix(file, "assets/")) || strings.ContainsAny(file, "\r\n\t:") || len(content) == 0 {
			return ErrSkillMetadata
		}
		switch strings.ToLower(path.Ext(file)) {
		case ".md", ".txt", ".json", ".csv":
			if !utf8.Valid(content) || strings.IndexByte(string(content), 0) >= 0 || (strings.EqualFold(path.Ext(file), ".json") && !json.Valid(content)) {
				return ErrSkillMetadata
			}
		case ".png":
			if !strings.HasPrefix(string(content), "\x89PNG\r\n\x1a\n") {
				return ErrSkillMetadata
			}
		case ".jpg", ".jpeg":
			if !strings.HasPrefix(string(content), "\xff\xd8\xff") {
				return ErrSkillMetadata
			}
		case ".webp":
			if len(content) < 12 || string(content[:4]) != "RIFF" || string(content[8:12]) != "WEBP" {
				return ErrSkillMetadata
			}
		default:
			return ErrSkillMetadata
		}
	}
	return nil
}
