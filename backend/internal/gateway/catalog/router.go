package catalog

import (
	"context"
	cryptorand "crypto/rand"
	"encoding/binary"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	redisclient "github.com/redis/go-redis/v9"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

const (
	maxLocalMapEntries = 8192
	defaultLeaseTTL    = 5 * time.Minute
)

var acquireQuotaLua = redisclient.NewScript(`
local leaseKey = KEYS[1]
local rpmKey   = KEYS[2]
local nowMs    = tonumber(ARGV[1])
local expMs    = tonumber(ARGV[2])
local maxConc  = tonumber(ARGV[3])
local rpmLimit = tonumber(ARGV[4])
local leaseId  = ARGV[5]
local ttlSec   = tonumber(ARGV[6])

redis.call('ZREMRANGEBYSCORE', leaseKey, '-inf', nowMs)
if maxConc > 0 and redis.call('ZCARD', leaseKey) >= maxConc then
  return 0
end
if rpmLimit > 0 then
  redis.call('ZREMRANGEBYSCORE', rpmKey, '-inf', nowMs - 60000)
  if redis.call('ZCARD', rpmKey) >= rpmLimit then
    return 0
  end
  redis.call('ZADD', rpmKey, nowMs, leaseId)
  redis.call('EXPIRE', rpmKey, 120)
end
redis.call('ZADD', leaseKey, expMs, leaseId)
redis.call('EXPIRE', leaseKey, ttlSec)
return 1
`)

var releaseQuotaLua = redisclient.NewScript(`
return redis.call('ZREM', KEYS[1], ARGV[1])
`)

// Router selects healthy routes and credentials completely outside database transactions.
// It implements BeefTV's priority+weighted+variant selection and 3-level health cooldown
// upgraded with Redis multi-replica sliding-window RPM & lease-scoped concurrency.
type Router struct {
	redis *redisclient.Client
	clock func() time.Time

	mu        sync.Mutex
	cooldowns map[string]time.Time
	leases    map[string]map[string]time.Time
	rpmWindow map[string][]time.Time
}

// NewRouter constructs a Router backed by optional Redis (with safe local fallback).
func NewRouter(redis *redisclient.Client) *Router {
	return &Router{
		redis:     redis,
		clock:     time.Now,
		cooldowns: make(map[string]time.Time),
		leases:    make(map[string]map[string]time.Time),
		rpmWindow: make(map[string][]time.Time),
	}
}

// Candidate pairs a logical route with an active credential on that channel.
type Candidate struct {
	Route      model.LogicalModelRoute
	Credential model.Credential
}

// Select chooses the best eligible (Route, Credential) pair and acquires its concurrency/RPM lease.
func (r *Router) Select(
	ctx context.Context,
	candidates []Candidate,
	intent model.RouteIntent,
	excludedRoutes map[uuid.UUID]bool,
	excludedCreds map[uuid.UUID]bool,
	leaseTTL time.Duration,
) (Candidate, string, string, error) {
	if leaseTTL <= 0 {
		leaseTTL = defaultLeaseTTL
	}

	// Group eligible candidates by minimum priority (lower priority integer = higher preference).
	tiers := make(map[int][]Candidate)
	priorities := make([]int, 0, len(candidates))
	seenPriority := make(map[int]bool)

	for _, c := range candidates {
		if !c.Route.Enabled || !c.Route.ChannelEnabled || c.Route.Weight <= 0 {
			continue
		}
		if c.Credential.State != model.CredentialActive || c.Credential.Weight <= 0 {
			continue
		}
		if excludedRoutes[c.Route.ID] || excludedCreds[c.Credential.ID] {
			continue
		}
		if len(c.Route.Variants) > 0 && ResolveVariant(c.Route, intent.Options) == "" {
			continue
		}
		if r.IsBlocked(ctx, c.Route, c.Credential) {
			continue
		}
		p := c.Route.Priority
		if !seenPriority[p] {
			seenPriority[p] = true
			priorities = append(priorities, p)
		}
		tiers[p] = append(tiers[p], c)
	}
	if len(priorities) == 0 {
		return Candidate{}, "", "", model.ErrUnavailable
	}

	// Sort priorities ascending (0 is primary, 1 is backup, etc.).
	for i := 0; i < len(priorities); i++ {
		for j := i + 1; j < len(priorities); j++ {
			if priorities[j] < priorities[i] {
				priorities[i], priorities[j] = priorities[j], priorities[i]
			}
		}
	}

	// Within each priority tier, try weighted picks until one acquires quota lease.
	for _, p := range priorities {
		pool := append([]Candidate(nil), tiers[p]...)
		for len(pool) > 0 {
			idx := weightedPickIndex(pool)
			chosen := pool[idx]
			pool = append(pool[:idx], pool[idx+1:]...)

			group := effectiveQuotaGroup(chosen.Credential)
			leaseID := uuid.NewString()
			if r.acquireQuota(ctx, group, leaseID, chosen.Credential.MaxConcurrency, chosen.Credential.RPMLimit, leaseTTL) {
				return chosen, leaseID, group, nil
			}
		}
	}

	return Candidate{}, "", "", model.ErrUnavailable
}

// Release frees a previously acquired concurrency lease.
func (r *Router) Release(ctx context.Context, quotaGroup, leaseID string) {
	if r == nil || quotaGroup == "" || leaseID == "" {
		return
	}
	if r.redis != nil {
		leaseKey := fmt.Sprintf("gw:quota:{%s}:leases", quotaGroup)
		_ = releaseQuotaLua.Run(ctx, r.redis, []string{leaseKey}, leaseID).Err()
	}
	r.mu.Lock()
	if m, ok := r.leases[quotaGroup]; ok {
		delete(m, leaseID)
		if len(m) == 0 {
			delete(r.leases, quotaGroup)
		}
	}
	r.mu.Unlock()
}

// RecordFailure records a BeefTV+Magpie 3-level cooldown:
//   - 401/403 -> credential (10m, never kills sibling healthy keys on same channel)
//   - 404/405/501 -> credential + route (10m, never kills sibling healthy models on same key)
//   - 429 -> quota group (Retry-After or 30s)
//   - 5xx / transport -> credential + route (15s)
func (r *Router) RecordFailure(ctx context.Context, route model.LogicalModelRoute, cred model.Credential, statusCode int, retryAfter time.Duration) {
	if r == nil {
		return
	}
	var key string
	var dur time.Duration
	switch statusCode {
	case 401, 403:
		key = fmt.Sprintf("gw:cd:cred:%s", cred.ID.String())
		dur = 10 * time.Minute
	case 404, 405, 501:
		key = fmt.Sprintf("gw:cd:cred-route:%s:%s", cred.ID.String(), route.ID.String())
		dur = 10 * time.Minute
	case 429:
		key = fmt.Sprintf("gw:cd:quota:%s", effectiveQuotaGroup(cred))
		dur = 30 * time.Second
		if retryAfter > 0 {
			dur = retryAfter
		}
	default:
		if statusCode >= 500 || statusCode == 0 {
			key = fmt.Sprintf("gw:cd:cred-route:%s:%s", cred.ID.String(), route.ID.String())
			dur = 15 * time.Second
		}
	}
	if key == "" || dur <= 0 {
		return
	}
	r.setCooldown(ctx, key, dur)
}

// IsBlocked reports whether any of the 3 health scopes for (route, cred) is cooling down.
func (r *Router) IsBlocked(ctx context.Context, route model.LogicalModelRoute, cred model.Credential) bool {
	if r == nil {
		return false
	}
	keys := []string{
		fmt.Sprintf("gw:cd:cred:%s", cred.ID.String()),
		fmt.Sprintf("gw:cd:cred-route:%s:%s", cred.ID.String(), route.ID.String()),
		fmt.Sprintf("gw:cd:quota:%s", effectiveQuotaGroup(cred)),
	}
	if r.redis != nil {
		vals, err := r.redis.MGet(ctx, keys...).Result()
		if err == nil {
			for _, v := range vals {
				if v != nil {
					return true
				}
			}
			return false
		}
	}
	now := r.clock()
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, k := range keys {
		until, ok := r.cooldowns[k]
		if !ok {
			continue
		}
		if until.After(now) {
			return true
		}
		delete(r.cooldowns, k)
	}
	return false
}

// ResolveVariant resolves BeefTV-style ChannelModelVariant selectors for media SKU routing.
// Returns the matched upstream model ID, route.UpstreamModelID if no variants are defined,
// or "" if variants are defined but none matches the request options.
func ResolveVariant(route model.LogicalModelRoute, options map[string]string) string {
	if len(route.Variants) == 0 {
		return route.UpstreamModelID
	}
	bestScore := -1
	bestModel := ""
	for _, v := range route.Variants {
		if !v.Enabled || strings.TrimSpace(v.UpstreamModelID) == "" {
			continue
		}
		matched := true
		specificity := 0
		for k, expected := range v.Selector {
			exp := strings.ToLower(strings.TrimSpace(expected))
			if exp == "" || exp == "*" || exp == "any" {
				continue
			}
			actual := strings.ToLower(strings.TrimSpace(options[k]))
			if actual != exp {
				matched = false
				break
			}
			specificity++
		}
		if matched && specificity > bestScore {
			bestScore = specificity
			bestModel = strings.TrimSpace(v.UpstreamModelID)
		}
	}
	return bestModel
}

func (r *Router) setCooldown(ctx context.Context, key string, dur time.Duration) {
	if r.redis != nil {
		_ = r.redis.Set(ctx, key, "1", dur).Err()
	}
	now := r.clock()
	r.mu.Lock()
	if len(r.cooldowns) >= maxLocalMapEntries {
		for k, until := range r.cooldowns {
			if !until.After(now) {
				delete(r.cooldowns, k)
			}
		}
	}
	r.cooldowns[key] = now.Add(dur)
	r.mu.Unlock()
}

func (r *Router) acquireQuota(ctx context.Context, group, leaseID string, maxConc, rpm int, ttl time.Duration) bool {
	now := r.clock()
	if r.redis != nil {
		leaseKey := fmt.Sprintf("gw:quota:{%s}:leases", group)
		rpmKey := fmt.Sprintf("gw:quota:{%s}:rpm", group)
		ttlSec := int(math.Ceil(ttl.Seconds()))
		if ttlSec < 30 {
			ttlSec = 30
		}
		res, err := acquireQuotaLua.Run(ctx, r.redis, []string{leaseKey, rpmKey},
			now.UnixMilli(), now.Add(ttl).UnixMilli(), maxConc, rpm, leaseID, ttlSec,
		).Int()
		if err == nil {
			return res == 1
		}
		// On transient Redis error, fall back safely to process-local quota enforcement.
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	leases := r.leases[group]
	for id, exp := range leases {
		if !exp.After(now) {
			delete(leases, id)
		}
	}
	if maxConc > 0 && len(leases) >= maxConc {
		return false
	}
	if rpm > 0 {
		cutoff := now.Add(-time.Minute)
		window := r.rpmWindow[group]
		kept := window[:0]
		for _, ts := range window {
			if ts.After(cutoff) {
				kept = append(kept, ts)
			}
		}
		if len(kept) >= rpm {
			r.rpmWindow[group] = kept
			return false
		}
		r.rpmWindow[group] = append(kept, now)
	}
	if leases == nil {
		leases = make(map[string]time.Time)
		r.leases[group] = leases
	}
	leases[leaseID] = now.Add(ttl)
	return true
}

func effectiveQuotaGroup(cred model.Credential) string {
	if g := strings.TrimSpace(cred.QuotaGroup); g != "" {
		return g
	}
	return cred.ID.String()
}

func weightedPickIndex(candidates []Candidate) int {
	if len(candidates) <= 1 {
		return 0
	}
	var total int64
	for _, c := range candidates {
		w := int64(c.Route.Weight) * int64(c.Credential.Weight)
		if w <= 0 {
			w = 1
		}
		total += w
	}
	var raw [8]byte
	if _, err := cryptorand.Read(raw[:]); err != nil {
		return 0
	}
	pick := int64(binary.LittleEndian.Uint64(raw[:]) % uint64(total))
	for i, c := range candidates {
		w := int64(c.Route.Weight) * int64(c.Credential.Weight)
		if w <= 0 {
			w = 1
		}
		if pick < w {
			return i
		}
		pick -= w
	}
	return len(candidates) - 1
}
