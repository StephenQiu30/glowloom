package boundaries_test

import (
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestSubjectCatalogueUsesWorkspaceProjectScope(t *testing.T) {
	assertNoTableReference(t, filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/subject_catalogue.go"), "workspace.project")
}

func TestGeneratedMediaUsesOperationPersistence(t *testing.T) {
	dir := filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres")
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Media PostgreSQL files: %v", err)
	}
	for _, path := range paths {
		if filepath.Base(path) == "storage_empty_deployment.go" {
			// Empty-deployment bootstrap counts all persisted references by schema.
			assertNoTableReference(t, path, "operation.", "operation.operation")
		} else {
			assertNoTableReference(t, path, "operation.")
		}
	}
}
func TestMediaToolUsesWorkspaceProjectAuthority(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/media/mediatool/adapter/postgres", "workspace.project")
}

func TestPromptUsesOwningReferenceReaders(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/creation/prompt/adapter/postgres", "media.")
	assertNoPackageTableReferences(t, "internal/creation/prompt/adapter/postgres", "bible.")
}

func TestMediaUsesOwnerForDepthCleanup(t *testing.T) {
	dir := filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres")
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Media PostgreSQL files: %v", err)
	}
	for _, path := range paths {
		switch filepath.Base(path) {
		case "storage_inventory.go":
			assertNoTableReference(t, path, "mediatool.", "mediatool.depth_object")
		case "storage_empty_deployment.go":
			assertNoTableReference(t, path, "mediatool.", "mediatool.depth_job", "mediatool.export_job", "mediatool.transcription_job")
		default:
			assertNoTableReference(t, path, "mediatool.")
		}
	}
}

func TestCanvasOwnsSavedQuoteSourceSQL(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/execution/operation/adapter/postgres", "canvas.")
	assertNoPackageTableReferences(t, "internal/app/aigateway", "canvas.")
}

func TestOperationWorkflowUsesCatalogAndBilling(t *testing.T) {
	path := filepath.Join(serviceLayoutRoot(t), "internal/execution/operation/adapter/postgres/workflow_load.go")
	assertNoTableReference(t, path, "catalog.")
	assertNoTableReference(t, path, "billing.")
}

func TestOperationDeliveryUsesMediaAssetFacts(t *testing.T) {
	// Keep the known references for other contracts until their callers migrate.
	remaining := map[string][]string{
		"create_free_quote.go": {"FROM media.media_asset"},
		"history_publication.go": {
			"JOIN media.media_asset asset ON asset.id=output.media_asset_id AND asset.project_id=op.project_id",
			"JOIN media.media_asset a ON a.id=w.media_asset_id AND a.project_id=p.id AND output.media_asset_id=a.id AND NOT a.is_delete AND a.status='ready' AND a.moderation_status='passed'",
			"LEFT JOIN media.object_location location ON location.id=a.object_location_id",
		},
		"managed_binding.go":        {"SELECT object_key FROM media.media_asset WHERE id=? AND project_id=? AND status='ready' AND moderation_status IN ('passed','skipped') AND NOT is_delete"},
		"personal_history_facts.go": {"LEFT JOIN media.media_asset asset ON asset.id=output.media_asset_id AND asset.project_id=candidate_op.project_id"},
		"project_media.go":          {"media.object_location", "JOIN media.media_asset AS a ON a.id = i.media_asset_id AND a.project_id = o.project_id"},
		"public_query.go":           {"FROM operation.operation_output output JOIN media.media_asset asset ON asset.id=output.media_asset_id AND asset.project_id=output.project_id"},
		"workflow_consent.go":       {"FROM media.media_asset"},
	}
	dir := filepath.Join(serviceLayoutRoot(t), "internal/execution/operation/adapter/postgres")
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Operation PostgreSQL files: %v", err)
	}
	for _, path := range paths {
		name := filepath.Base(path)
		inspectTableReferences(t, path, "media.", func(position token.Position, value string) {
			for _, line := range strings.Split(value, "\n") {
				if !mentionsTable(line, "media.") {
					continue
				}
				index := slices.Index(remaining[name], strings.TrimSpace(line))
				if index == -1 {
					t.Errorf("%s: Media fact must be accessed through its owning module: %s", position, strings.TrimSpace(line))
					continue
				}
				remaining[name] = slices.Delete(remaining[name], index, index+1)
			}
		})
	}
	for name, lines := range remaining {
		if len(lines) > 0 {
			t.Errorf("%s: remove obsolete Media exceptions: %q", name, lines)
		}
	}
}

func TestGatewayDeliveryUsesMediaAssetFacts(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/app/aigateway", "media.")
}

func TestGatewayUsesWorkspaceModelDefaults(t *testing.T) {
	const historicalReceipt = `SELECT request_hash,status_code,response_body AS response FROM infra.idempotency_record
		WHERE service_owner=infra.runtime_owner() AND actor_id=? AND idem_key=? AND NOT is_delete AND expires_at>statement_timestamp()
		  AND jsonb_typeof(response_body->'default_models')='object' AND jsonb_exists(response_body,'project_id')`
	dir := filepath.Join(serviceLayoutRoot(t), "internal/app/aigateway")
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate AI gateway Go files: %v", err)
	}
	for _, path := range paths {
		inspectTableReferences(t, path, "default_models", func(position token.Position, value string) {
			if filepath.Base(path) == "defaults.go" && value == historicalReceipt {
				return
			}
			t.Errorf("%s: project default models must use Workspace persistence", position)
		})
	}
}

func TestGatewayProjectAuthorizationUsesWorkspace(t *testing.T) {
	dir := filepath.Join(serviceLayoutRoot(t), "internal/app/aigateway")
	for _, name := range []string{"runtime.go", "history.go"} {
		assertNoTableReference(t, filepath.Join(dir, name), "workspace.project")
	}
}

func TestSemanticIndexUsesEvidencePersistence(t *testing.T) {
	for _, directory := range []string{"internal/app/aigateway", "cmd/glowloom"} {
		assertNoPackageTableReferences(t, directory, "workspace.evidence_semantic_policy")
		assertNoPackageTableReferences(t, directory, "workspace.agent_evidence_vector_manifest")
	}
}

func TestGoDoesNotOwnProjectVectors(t *testing.T) {
	root := serviceLayoutRoot(t)
	for _, dir := range []string{"internal/app/aigateway", "internal/app/agent", "internal/creation/evidence/adapter/postgres"} {
		assertNoPackageTableReferences(t, dir, "workspace.evidence_vector_manifest")
	}
	if _, err := os.Stat(filepath.Join(root, "internal/creation/evidence/adapter/milvus")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("project Milvus adapter belongs to Agent, not Go: %v", err)
	}
}

func assertNoPackageTableReferences(t *testing.T, directory, tablePrefix string) {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(serviceLayoutRoot(t), directory, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Go files in %s: %v", directory, err)
	}
	for _, path := range paths {
		assertNoTableReference(t, path, tablePrefix)
	}
}

func assertNoTableReference(t *testing.T, path, tablePrefix string, allowedLiterals ...string) {
	t.Helper()
	inspectTableReferences(t, path, tablePrefix, func(position token.Position, value string) {
		if !slices.Contains(allowedLiterals, value) {
			t.Errorf("%s: table %q must be accessed through its owning module", position, tablePrefix)
		}
	})
}

func inspectTableReferences(t *testing.T, path, tablePrefix string, found func(token.Position, string)) {
	t.Helper()
	positions := token.NewFileSet()
	file, err := parser.ParseFile(positions, path, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	ast.Inspect(file, func(node ast.Node) bool {
		literal, ok := node.(*ast.BasicLit)
		if !ok || literal.Kind != token.STRING {
			return true
		}
		value, err := strconv.Unquote(literal.Value)
		if err != nil {
			t.Fatal(err)
		}
		if mentionsTable(value, tablePrefix) {
			found(positions.Position(literal.Pos()), value)
		}
		return true
	})
}

func mentionsTable(value, prefix string) bool {
	return strings.Contains(strings.ToLower(strings.ReplaceAll(value, `"`, "")), prefix)
}
