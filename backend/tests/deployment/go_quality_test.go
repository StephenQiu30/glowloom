package deployment_test

import (
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/spf13/viper"
)

func TestBackendCIEnforcesFullGoQuality(t *testing.T) {
	config := viper.New()
	config.SetConfigFile(filepath.Join("..", "..", "..", ".github", "workflows", "ci.yml"))
	if err := config.ReadInConfig(); err != nil {
		t.Fatal(err)
	}
	if got := config.GetString("jobs.backend.defaults.run.working-directory"); got != "backend" {
		t.Fatalf("Go quality checks run outside the canonical module: %q", got)
	}
	var steps []struct {
		Run             string
		If              string
		ContinueOnError bool `mapstructure:"continue-on-error"`
	}
	if err := config.UnmarshalKey("jobs.backend.steps", &steps); err != nil {
		t.Fatal(err)
	}
	var commands strings.Builder
	for _, step := range steps {
		commands.WriteString(step.Run)
		commands.WriteByte('\n')
		if !strings.Contains(step.Run, "golangci-lint") && !strings.Contains(step.Run, "govulncheck") {
			continue
		}
		if step.ContinueOnError {
			t.Error("Go quality step must fail CI on error")
		}
		if step.If != "" {
			t.Errorf("Go quality step must run on ordinary backend CI: %q", step.If)
		}
		for _, bypass := range []string{"--new", "--issues-exit-code", "|| true"} {
			if strings.Contains(step.Run, bypass) {
				t.Errorf("Go quality gate bypasses full failures with %q", bypass)
			}
		}
	}
	run := commands.String()
	for _, tool := range []string{"github.com/golangci/golangci-lint/v2/cmd/golangci-lint", "golang.org/x/vuln/cmd/govulncheck"} {
		pinned := regexp.MustCompile(`go install ` + regexp.QuoteMeta(tool) + `@v\d+\.\d+\.\d+(\s|$)`)
		if !pinned.MatchString(run) {
			t.Errorf("CI does not pin %s to a reproducible version", tool)
		}
	}
	for _, command := range []string{"golangci-lint\" run ./...", "go vet ./...", "go build ./...", "govulncheck\" ./..."} {
		if !strings.Contains(run, command) {
			t.Errorf("CI is missing full module check %q", command)
		}
	}
}
