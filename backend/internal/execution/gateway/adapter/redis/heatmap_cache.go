// Package redis caches platform and personal credit activity calendars in Redis.
package redis

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	redisclient "github.com/redis/go-redis/v9"

	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
)

const (
	adminHeatmapEpochKey   = "credits:admin:heatmap:epoch"
	currentYearCacheTTL    = 5 * time.Minute
	historicalYearCacheTTL = time.Hour
	epochTTL               = 24 * time.Hour
)

// HeatmapCache stores computed credit activity calendars in Redis to avoid repeated full-year DB scans.
type HeatmapCache struct {
	client *redisclient.Client
}

// NewHeatmapCache constructs a Redis-backed credit activity cache. A nil client acts as a pass-through.
func NewHeatmapCache(client *redisclient.Client) *HeatmapCache {
	if client == nil {
		return nil
	}
	return &HeatmapCache{client: client}
}

func adminHeatmapScopeSegment(scope *uuid.UUID) string {
	if scope == nil || *scope == uuid.Nil {
		return "all"
	}
	return scope.String()
}

func personalEpochKey(scopeID uuid.UUID) string {
	return "credits:personal:activity:epoch:" + scopeID.String()
}

func (c *HeatmapCache) readEpoch(ctx context.Context, key string) string {
	if c == nil || c.client == nil {
		return "0"
	}
	val, err := c.client.Get(ctx, key).Result()
	if err != nil {
		return "0"
	}
	if _, err := strconv.ParseInt(val, 10, 64); err != nil {
		return "0"
	}
	return val
}

func adminHeatmapKey(epoch string, year int, scope *uuid.UUID) string {
	return fmt.Sprintf("credits:admin:heatmap:v1:%s:%d:%s", epoch, year, adminHeatmapScopeSegment(scope))
}

func personalActivityKey(epoch string, scopeID uuid.UUID, year int) string {
	return fmt.Sprintf("credits:personal:activity:v1:%s:%s:%d", epoch, scopeID.String(), year)
}

func cacheTTLForYear(resolvedYear int, today string) time.Duration {
	if len(today) >= 4 {
		if cur, err := strconv.Atoi(today[:4]); err == nil && resolvedYear > 0 && resolvedYear < cur {
			return historicalYearCacheTTL
		}
	}
	return currentYearCacheTTL
}

// GetAdminHeatmap returns a cached platform credit report if present in Redis.
func (c *HeatmapCache) GetAdminHeatmap(ctx context.Context, year int, scope *uuid.UUID) (pg.CreditHeatmapReport, bool, error) {
	var out pg.CreditHeatmapReport
	if c == nil || c.client == nil {
		return out, false, nil
	}
	epoch := c.readEpoch(ctx, adminHeatmapEpochKey)
	raw, err := c.client.Get(ctx, adminHeatmapKey(epoch, year, scope)).Bytes()
	if errors.Is(err, redisclient.Nil) {
		return out, false, nil
	}
	if err != nil {
		return out, false, fmt.Errorf("read admin heatmap cache: %w", err)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, false, fmt.Errorf("decode admin heatmap cache: %w", err)
	}
	return out, true, nil
}

// PutAdminHeatmap caches a platform credit report in Redis.
func (c *HeatmapCache) PutAdminHeatmap(ctx context.Context, requestedYear int, scope *uuid.UUID, report pg.CreditHeatmapReport) error {
	if c == nil || c.client == nil {
		return nil
	}
	payload, err := json.Marshal(report)
	if err != nil {
		return fmt.Errorf("encode admin heatmap cache: %w", err)
	}
	epoch := c.readEpoch(ctx, adminHeatmapEpochKey)
	ttl := cacheTTLForYear(report.Year, report.Today)
	pipe := c.client.Pipeline()
	pipe.Set(ctx, adminHeatmapKey(epoch, requestedYear, scope), payload, ttl)
	if requestedYear != report.Year && report.Year > 0 {
		pipe.Set(ctx, adminHeatmapKey(epoch, report.Year, scope), payload, ttl)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("write admin heatmap cache: %w", err)
	}
	return nil
}

// GetPersonalActivity returns a cached personal credit activity projection if present in Redis.
func (c *HeatmapCache) GetPersonalActivity(ctx context.Context, scopeID uuid.UUID, year int) (billingapp.PersonalCreditActivity, bool, error) {
	var out billingapp.PersonalCreditActivity
	if c == nil || c.client == nil || scopeID == uuid.Nil {
		return out, false, nil
	}
	epoch := c.readEpoch(ctx, personalEpochKey(scopeID))
	raw, err := c.client.Get(ctx, personalActivityKey(epoch, scopeID, year)).Bytes()
	if errors.Is(err, redisclient.Nil) {
		return out, false, nil
	}
	if err != nil {
		return out, false, fmt.Errorf("read personal credit activity cache: %w", err)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, false, fmt.Errorf("decode personal credit activity cache: %w", err)
	}
	return out, true, nil
}

// PutPersonalActivity caches a personal credit activity projection in Redis.
func (c *HeatmapCache) PutPersonalActivity(ctx context.Context, scopeID uuid.UUID, requestedYear int, activity billingapp.PersonalCreditActivity) error {
	if c == nil || c.client == nil || scopeID == uuid.Nil {
		return nil
	}
	payload, err := json.Marshal(activity)
	if err != nil {
		return fmt.Errorf("encode personal credit activity cache: %w", err)
	}
	epoch := c.readEpoch(ctx, personalEpochKey(scopeID))
	ttl := cacheTTLForYear(activity.Year, activity.Today)
	pipe := c.client.Pipeline()
	pipe.Set(ctx, personalActivityKey(epoch, scopeID, requestedYear), payload, ttl)
	if requestedYear != activity.Year && activity.Year > 0 {
		pipe.Set(ctx, personalActivityKey(epoch, scopeID, activity.Year), payload, ttl)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("write personal credit activity cache: %w", err)
	}
	return nil
}

// InvalidateAdmin bumps the global admin heatmap epoch so stale entries expire out-of-band.
func (c *HeatmapCache) InvalidateAdmin(ctx context.Context) error {
	if c == nil || c.client == nil {
		return nil
	}
	pipe := c.client.Pipeline()
	pipe.Incr(ctx, adminHeatmapEpochKey)
	pipe.Expire(ctx, adminHeatmapEpochKey, epochTTL)
	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("invalidate admin heatmap cache: %w", err)
	}
	return nil
}

// InvalidateScope bumps both the scope's personal calendar epoch and the platform admin epoch.
func (c *HeatmapCache) InvalidateScope(ctx context.Context, scopeID uuid.UUID) error {
	if c == nil || c.client == nil {
		return nil
	}
	pipe := c.client.Pipeline()
	pipe.Incr(ctx, adminHeatmapEpochKey)
	pipe.Expire(ctx, adminHeatmapEpochKey, epochTTL)
	if scopeID != uuid.Nil {
		key := personalEpochKey(scopeID)
		pipe.Incr(ctx, key)
		pipe.Expire(ctx, key, epochTTL)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("invalidate credit heatmap caches: %w", err)
	}
	return nil
}
