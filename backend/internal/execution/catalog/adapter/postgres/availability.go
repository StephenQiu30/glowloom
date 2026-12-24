package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// readModelAvailability reads bounded batches inside each caller's authorized snapshot.
// Read-only probes never contribute to verified_modes.
func readOwnModelAvailability(tx *gorm.DB, ids []uuid.UUID) (map[uuid.UUID]application.ModelAvailability, error) {
	result := make(map[uuid.UUID]application.ModelAvailability, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	var rows []struct {
		ID                                                                       uuid.UUID
		ReleaseID, ModelVersionID, PriceVersionID, ConfigVersionID, CredentialID *uuid.UUID
		Enabled, CredentialReady, PriceReady, VersionsCurrent                    bool
		ModeContractReady                                                        bool
		Modes, Verified                                                          platformdb.JSONB
		Config                                                                   platformdb.JSONB
		Capability                                                               string
	}
	// A saved model version is a draft. New execution keeps the active release
	// until an explicit activation; provider configuration changes still revoke it.
	err := tx.Table("catalog.model_profile AS m").
		Select(`m.id, m.capability, cfg.config,
			COALESCE(v.modes <@ cap.modes AND cardinality(v.modes) > 0, false) AS mode_contract_ready,
			r.id AS release_id, r.model_version_id, r.price_version_id, r.config_version_id, c.id AS credential_id,
			(m.status = 'active' AND p.status = 'active' AND NOT p.is_delete AND NOT COALESCE(preset.emergency_disabled, false)) AS enabled,
			(c.id IS NOT NULL AND COALESCE(c.last_test_result NOT IN ('auth_failed'), true)) AS credential_ready,
			(price.id IS NOT NULL AND price.effective_from <= transaction_timestamp() AND price.source_url IS NOT NULL AND price.reviewed_at <= transaction_timestamp()
			 AND procurement.id IS NOT NULL AND procurement.effective_from <= transaction_timestamp() AND procurement.source_url IS NOT NULL AND procurement.reviewed_at <= transaction_timestamp()) AS price_ready,
			COALESCE(p.current_config_version_id = r.config_version_id, false) AS versions_current,
			COALESCE(to_jsonb(v.modes), '[]'::jsonb) AS modes,
			COALESCE((SELECT jsonb_agg(DISTINCT verified.mode) FROM catalog.verified_route_key verified WHERE verified.release_id = r.id), '[]'::jsonb) AS verified`).
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
		Joins("LEFT JOIN catalog.capability AS cap ON cap.key = m.capability AND NOT cap.is_delete").
		Joins("LEFT JOIN catalog.model_release AS r ON r.id = m.active_release_id AND r.model_id = m.id AND r.status = 'active'").
		Joins("LEFT JOIN catalog.model_profile_version AS v ON v.id = COALESCE(r.model_version_id, m.current_version_id) AND NOT v.is_delete").
		Joins("LEFT JOIN catalog.provider_config_version AS cfg ON cfg.id = r.config_version_id AND cfg.provider_id = p.id").
		Joins("LEFT JOIN catalog.provider_preset_version AS pv ON pv.id = cfg.preset_version_id").
		Joins("LEFT JOIN catalog.provider_preset AS preset ON preset.id = pv.preset_id").
		Joins(`LEFT JOIN LATERAL (SELECT k.* FROM catalog.provider_credential k WHERE k.provider_id = p.id AND NOT k.is_delete
			AND (k.status = 'active' OR (k.status = 'draining' AND k.pool_enabled))
			ORDER BY (k.last_test_result IS DISTINCT FROM 'auth_failed') DESC, (k.status = 'active') DESC, k.id LIMIT 1) c ON true`).
		Joins("LEFT JOIN catalog.price_rule_version AS price ON price.id = r.price_version_id AND price.model_profile_id = m.id AND NOT price.is_delete").
		Joins("LEFT JOIN catalog.price_rule_version AS procurement ON procurement.id::text = price.rule->>'procurement_price_version_id' AND procurement.model_profile_id = m.id AND NOT procurement.is_delete").
		Where("m.id IN ? AND NOT m.is_delete", ids).
		Scan(&rows).Error
	if err != nil {
		return nil, fmt.Errorf("read model availability: %w", err)
	}
	for _, row := range rows {
		f := application.ModelAvailabilityFacts{Enabled: row.Enabled, CredentialReady: row.CredentialReady, PriceReady: row.PriceReady, VersionsCurrent: row.VersionsCurrent}
		if row.ReleaseID != nil {
			f.ReleaseID = *row.ReleaseID
		}
		if row.ModelVersionID != nil {
			f.ModelVersionID = *row.ModelVersionID
		}
		if row.PriceVersionID != nil {
			f.PriceVersionID = *row.PriceVersionID
		}
		if row.ConfigVersionID != nil {
			f.ConfigVersionID = *row.ConfigVersionID
		}
		if row.CredentialID != nil {
			f.CredentialID = *row.CredentialID
		}
		if json.Unmarshal(row.Modes, &f.Modes) != nil || json.Unmarshal(row.Verified, &f.VerifiedModes) != nil {
			return nil, application.ErrInvalidModelCatalog
		}
		if f.ReleaseID != uuid.Nil {
			err := validateReleaseContract(tx, row.ID, application.CreateReleaseInput{ModelVersionID: f.ModelVersionID, PriceVersionID: f.PriceVersionID, ConfigVersionID: f.ConfigVersionID})
			if err != nil && !errors.Is(err, application.ErrModelSourceUnavailable) {
				return nil, err
			}
			var config domain.ProviderConfig
			f.ContractCompatible = row.ModeContractReady && err == nil && json.Unmarshal(row.Config, &config) == nil && config.Validate() == nil && slices.Contains(config.Capabilities, strings.TrimSuffix(row.Capability, ".generate"))
		}
		result[row.ID] = application.ProjectModelAvailability(f)
	}
	return result, nil
}

// readModelAvailability adds only reviewed routes for the currently published
// pool. The public model identity and its commercial contract stay unchanged.
func readModelAvailability(tx *gorm.DB, ids []uuid.UUID) (map[uuid.UUID]application.ModelAvailability, error) {
	states, err := readOwnModelAvailability(tx, ids)
	if err != nil || len(ids) == 0 {
		return states, err
	}
	var rows []struct {
		ID   uuid.UUID
		Mode string
	}
	err = tx.Table("catalog.model_profile AS m").
		Distinct("m.id, ready.mode").
		Joins("JOIN catalog.model_release AS r ON r.id = m.active_release_id").
		Joins("JOIN catalog.model_profile_version AS mv ON mv.id = r.model_version_id AND coalesce(mv.limits->>'provider_endpoint', '') = ''").
		Joins("JOIN LATERAL (SELECT id FROM catalog.route_pool_version WHERE primary_release_id = r.id ORDER BY revision DESC LIMIT 1) v ON true").
		Joins("JOIN catalog.route_pool_ready AS ready ON ready.version_id = v.id").
		Where("m.id IN ?", ids).
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		st := states[row.ID]
		// A backup can replace a disabled connection or key, never an invalid sale.
		if slices.Contains(st.UnavailableReasons, "unsupported_contract") || slices.Contains(st.UnavailableReasons, "price_unverified") || slices.Contains(st.UnavailableReasons, "version_changed") {
			continue
		}
		for i, m := range st.ModeAvailability {
			if m.Mode == row.Mode {
				st.ModeAvailability[i] = application.ModeAvailability{Mode: m.Mode, Available: true, UnavailableReasons: []string{}}
				st.Available = true
				st.UnavailableReasons = []string{}
			}
		}
		states[row.ID] = st
	}
	return states, nil
}

// AvailableForNewExecution shares the list projection with authorized operation
// transactions. The caller owns project access; this reader never starts a
// transaction or treats a credential check as execution evidence.
func (s *Store) AvailableForNewExecution(ctx context.Context, versionID, releaseID uuid.UUID, mode string) (bool, error) {
	if s == nil || s.db == nil || versionID == uuid.Nil || releaseID == uuid.Nil || mode == "" {
		return false, nil
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return false, application.ErrInvalidModelCatalog
	}
	tx := s.db.WithContext(ctx)
	var row struct{ ID uuid.UUID }
	read := tx.Table("catalog.model_profile AS m").
		Select("m.id").
		Joins("JOIN catalog.model_profile_version AS v ON v.model_profile_id = m.id AND v.id = ?", versionID).
		Joins("JOIN catalog.model_release AS r ON r.id = m.active_release_id AND r.id = ? AND r.model_id = m.id", releaseID).
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
		Joins("JOIN catalog.provider_config_version AS cfg ON cfg.id = r.config_version_id AND cfg.provider_id = p.id").
		Joins("JOIN catalog.provider_preset_version AS pv ON pv.id = cfg.preset_version_id").
		Joins("JOIN catalog.provider_preset AS preset ON preset.id = pv.preset_id").
		Where("NOT m.is_delete").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "preset, p, m, r", Raw: true}}).
		Scan(&row)
	if read.Error != nil {
		return false, read.Error
	}
	if read.RowsAffected != 1 {
		return false, nil
	}
	states, err := readModelAvailability(tx, []uuid.UUID{row.ID})
	if err != nil {
		return false, err
	}
	state := states[row.ID]
	return state.ModelVersionID == versionID && state.ReleaseID == releaseID && state.AvailableForMode(mode), nil
}
