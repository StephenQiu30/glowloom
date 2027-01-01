// Package config loads and validates process configuration from GLOWLOOM_* environment variables.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/viper"
)

// ErrInvalid reports a configuration value that fails validation.
var ErrInvalid = errors.New("invalid configuration")

// Config is the validated configuration shared by every backend role.
type Config struct {
	AgentSearchKey                 string `json:"-" yaml:"-"`
	AgentSearchScopes              string
	AgentOrigin                    string
	AgentServiceToken              string `json:"-" yaml:"-"`
	AIGatewayOrigin                string
	AIGatewayServiceToken          string `json:"-" yaml:"-"`
	AIGatewayBusinessToken         string `json:"-" yaml:"-"`
	AIGatewayConsumerSlots         int64
	AIGatewayInteractiveReserved   int64
	AgentBusinessToken             string `json:"-" yaml:"-"`
	AgentBusinessGRPCAddr          string
	CanvasRuntimeURL               string
	CanvasCollaborationAddr        string
	CanvasRuntimeToken             string `json:"-" yaml:"-"`
	CanvasAuthorityToken           string `json:"-" yaml:"-"`
	CanvasAuthorityOrigin          string
	CanvasDBDSN                    string `json:"-" yaml:"-"`
	CanvasHTTPAddr                 string
	CanvasRoomID                   string
	CanvasRoomPeers                string
	CanvasGRPCAddr                 string
	CanvasServiceToken             string `json:"-" yaml:"-"`
	CanvasLifecycleOrigin          string
	CanvasHTTPOrigin               string
	Env                            string
	LogMode                        string
	MetricsToken                   string `json:"-" yaml:"-"`
	LogIngestToken                 string `json:"-" yaml:"-"`
	HTTPAddr                       string
	PublicOrigin                   string
	WorkerHealthAddr               string
	RelayHealthAddr                string
	LogLevel                       string
	DBDSN                          string `json:"-" yaml:"-"`
	PartitionMaintenanceDBDSN      string `json:"-" yaml:"-"`
	StorageMaintenanceDSN          string `json:"-" yaml:"-"`
	RedisURL                       string `json:"-" yaml:"-"`
	KafkaBrokers                   string
	ObjectStorage                  *ObjectStorageConfig
	CredentialPublicKeyPEM         string `json:"-" yaml:"-"`
	CredentialPrivateKeyPEM        string `json:"-" yaml:"-"`
	CredentialKeyID                string
	CredentialRequestMACKey        string `json:"-" yaml:"-"`
	GatewayMasterKeys              string `json:"-" yaml:"-"`
	GatewayAllowPrivateNetwork     bool
	VideoDepthPythonPath           string
	VideoDepthSourceDir            string
	VideoDepthModelPath            string
	VideoDepthDevice               string
	OTelEndpoint                   string
	SMTPEnabled                    bool
	SMTPHost                       string
	SMTPPort                       int
	SMTPTLSMode                    string
	SMTPUsername                   string
	SMTPPassword                   string `json:"-" yaml:"-"`
	SMTPFromEmail                  string
	SMTPFromName                   string
	IdentityJWTPrivateKey          string `json:"-" yaml:"-"`
	IdentityJWTVerifyKeys          string
	IdentityJWTActiveKID           string
	IdentityRefreshReceiptKey      string `json:"-" yaml:"-"`
	IdentityKey                    string `json:"-" yaml:"-"`
	IdentityMailSourceHourlyLimit  int
	IdentityMailGlobalHourlyLimit  int
	CreditCommandRequestsPerMinute int
	CreditCommandMaxAmountMicros   int64
	CreditCommandMaxDailyMicros    int64
	CreditServiceCallers           []CreditServiceCaller
}

// CreditServiceCaller binds an internal service identity to explicit wallet
// scopes and command actions. Secrets are accepted only from runtime config.
type CreditServiceCaller struct {
	ID      string                   `json:"id"`
	Scopes  []string                 `json:"scopes"`
	Actions []string                 `json:"actions"`
	Keys    []CreditServiceCallerKey `json:"keys"`
}

// CreditServiceCallerKey supports overlap during HMAC key rotation.
type CreditServiceCallerKey struct {
	ID     string `json:"id"`
	Secret string `json:"secret" yaml:"-"`
}

var (
	validEnvs      = map[string]bool{"local": true, "staging": true, "prod": true}
	validLogLevels = map[string]bool{"debug": true, "info": true, "warn": true, "error": true}
)

// Load reads the optional environment file and process variables, then validates the result.
func Load() (Config, error) {
	v := viper.New()
	v.AutomaticEnv()
	v.AllowEmptyEnv(true)
	v.SetDefault("GLOWLOOM_ENV", "local")
	v.SetDefault("GLOWLOOM_HTTP_ADDR", "127.0.0.1:8080")
	v.SetDefault("GLOWLOOM_PUBLIC_ORIGIN", "http://localhost:3000")
	v.SetDefault("GLOWLOOM_WORKER_HEALTH_ADDR", ":8081")
	v.SetDefault("GLOWLOOM_RELAY_HEALTH_ADDR", ":8082")
	v.SetDefault("GLOWLOOM_LOG_LEVEL", "info")
	v.SetDefault("GLOWLOOM_CREDIT_COMMANDS_PER_MINUTE", 120)
	v.SetDefault("GLOWLOOM_AI_GATEWAY_CONSUMER_SLOTS", 128)
	v.SetDefault("GLOWLOOM_AI_GATEWAY_INTERACTIVE_RESERVED", 16)
	if path := os.Getenv("GLOWLOOM_ENV_FILE"); path != "" {
		v.SetConfigFile(path)
		v.SetConfigType("env")
		if err := v.ReadInConfig(); err != nil {
			return Config{}, fmt.Errorf("%w: read GLOWLOOM_ENV_FILE: %w", ErrInvalid, err)
		}
	}

	cfg := Config{
		AgentSearchKey:                 strings.TrimSpace(v.GetString("GLOWLOOM_AGENT_SEARCH_KEY")),
		AgentSearchScopes:              strings.TrimSpace(v.GetString("GLOWLOOM_AGENT_SEARCH_SCOPES")),
		AgentOrigin:                    strings.TrimSpace(v.GetString("GLOWLOOM_AGENT_ORIGIN")),
		AgentServiceToken:              strings.TrimSpace(v.GetString("GLOWLOOM_AGENT_SERVICE_TOKEN")),
		AIGatewayOrigin:                strings.TrimSpace(v.GetString("GLOWLOOM_AI_GATEWAY_ORIGIN")),
		AIGatewayServiceToken:          strings.TrimSpace(v.GetString("GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN")),
		AIGatewayBusinessToken:         strings.TrimSpace(v.GetString("GLOWLOOM_AI_GATEWAY_BUSINESS_TOKEN")),
		AIGatewayConsumerSlots:         v.GetInt64("GLOWLOOM_AI_GATEWAY_CONSUMER_SLOTS"),
		AIGatewayInteractiveReserved:   v.GetInt64("GLOWLOOM_AI_GATEWAY_INTERACTIVE_RESERVED"),
		AgentBusinessToken:             strings.TrimSpace(v.GetString("GLOWLOOM_AGENT_BUSINESS_TOKEN")),
		AgentBusinessGRPCAddr:          strings.TrimSpace(v.GetString("GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR")),
		CanvasRuntimeURL:               strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_RUNTIME_URL")),
		CanvasCollaborationAddr:        strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_COLLAB_ADDR")),
		CanvasRuntimeToken:             v.GetString("GLOWLOOM_COLLAB_RUNTIME_TOKEN"),
		CanvasAuthorityToken:           strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_AUTHORITY_TOKEN")),
		CanvasAuthorityOrigin:          strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_AUTHORITY_ORIGIN")),
		CanvasDBDSN:                    strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_DB_DSN")),
		CanvasHTTPAddr:                 strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_HTTP_ADDR")),
		CanvasRoomID:                   strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_ROOM_ID")),
		CanvasRoomPeers:                strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_ROOM_PEERS")),
		CanvasGRPCAddr:                 strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_GRPC_ADDR")),
		CanvasServiceToken:             strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_SERVICE_TOKEN")),
		CanvasLifecycleOrigin:          strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_LIFECYCLE_ORIGIN")),
		CanvasHTTPOrigin:               strings.TrimSpace(v.GetString("GLOWLOOM_CANVAS_HTTP_ORIGIN")),
		Env:                            strings.TrimSpace(v.GetString("GLOWLOOM_ENV")),
		HTTPAddr:                       strings.TrimSpace(v.GetString("GLOWLOOM_HTTP_ADDR")),
		PublicOrigin:                   strings.TrimSpace(v.GetString("GLOWLOOM_PUBLIC_ORIGIN")),
		WorkerHealthAddr:               strings.TrimSpace(v.GetString("GLOWLOOM_WORKER_HEALTH_ADDR")),
		RelayHealthAddr:                strings.TrimSpace(v.GetString("GLOWLOOM_RELAY_HEALTH_ADDR")),
		LogLevel:                       strings.TrimSpace(v.GetString("GLOWLOOM_LOG_LEVEL")),
		DBDSN:                          strings.TrimSpace(v.GetString("GLOWLOOM_DB_DSN")),
		PartitionMaintenanceDBDSN:      strings.TrimSpace(v.GetString("GLOWLOOM_PARTITION_MAINTENANCE_DB_DSN")),
		StorageMaintenanceDSN:          strings.TrimSpace(v.GetString("GLOWLOOM_STORAGE_MAINTENANCE_DSN")),
		RedisURL:                       strings.TrimSpace(v.GetString("GLOWLOOM_REDIS_URL")),
		KafkaBrokers:                   strings.TrimSpace(v.GetString("GLOWLOOM_KAFKA_BROKERS")),
		CredentialPublicKeyPEM:         v.GetString("GLOWLOOM_CREDENTIAL_PUBLIC_KEY_PEM"),
		CredentialPrivateKeyPEM:        v.GetString("GLOWLOOM_CREDENTIAL_PRIVATE_KEY_PEM"),
		CredentialKeyID:                strings.TrimSpace(v.GetString("GLOWLOOM_CREDENTIAL_KEY_ID")),
		CredentialRequestMACKey:        strings.TrimSpace(v.GetString("GLOWLOOM_CREDENTIAL_REQUEST_MAC_KEY")),
		GatewayMasterKeys:              strings.TrimSpace(v.GetString("GLOWLOOM_GATEWAY_MASTER_KEYS")),
		GatewayAllowPrivateNetwork:     v.GetBool("GLOWLOOM_GATEWAY_ALLOW_PRIVATE_NETWORK"),
		VideoDepthPythonPath:           strings.TrimSpace(v.GetString("GLOWLOOM_VIDEO_DEPTH_PYTHON_PATH")),
		VideoDepthSourceDir:            strings.TrimSpace(v.GetString("GLOWLOOM_VIDEO_DEPTH_SOURCE_DIR")),
		VideoDepthModelPath:            strings.TrimSpace(v.GetString("GLOWLOOM_VIDEO_DEPTH_MODEL_PATH")),
		VideoDepthDevice:               strings.TrimSpace(v.GetString("GLOWLOOM_VIDEO_DEPTH_DEVICE")),
		OTelEndpoint:                   strings.TrimSpace(v.GetString("GLOWLOOM_OTEL_ENDPOINT")),
		SMTPEnabled:                    v.GetBool("SMTP_ENABLED"),
		SMTPHost:                       strings.TrimSpace(v.GetString("SMTP_HOST")),
		SMTPPort:                       v.GetInt("SMTP_PORT"),
		SMTPTLSMode:                    strings.TrimSpace(v.GetString("SMTP_TLS_MODE")),
		SMTPUsername:                   v.GetString("SMTP_USERNAME"),
		SMTPPassword:                   v.GetString("SMTP_PASSWORD"),
		SMTPFromEmail:                  strings.TrimSpace(v.GetString("SMTP_FROM_EMAIL")),
		SMTPFromName:                   strings.TrimSpace(v.GetString("SMTP_FROM_NAME")),
		IdentityJWTPrivateKey:          strings.TrimSpace(v.GetString("GLOWLOOM_IDENTITY_JWT_PRIVATE_KEY")),
		IdentityJWTVerifyKeys:          strings.TrimSpace(v.GetString("GLOWLOOM_IDENTITY_JWT_VERIFY_KEYS")),
		IdentityJWTActiveKID:           strings.TrimSpace(v.GetString("GLOWLOOM_IDENTITY_JWT_ACTIVE_KID")),
		IdentityRefreshReceiptKey:      strings.TrimSpace(v.GetString("GLOWLOOM_IDENTITY_REFRESH_RECEIPT_KEY")),
		LogMode:                        strings.TrimSpace(v.GetString("GLOWLOOM_LOG_MODE")),
		MetricsToken:                   strings.TrimSpace(v.GetString("GLOWLOOM_METRICS_TOKEN")),
		LogIngestToken:                 strings.TrimSpace(v.GetString("GLOWLOOM_LOG_INGEST_TOKEN")),
		IdentityKey:                    strings.TrimSpace(v.GetString("GLOWLOOM_IDENTITY_KEY")),
		IdentityMailSourceHourlyLimit:  v.GetInt("GLOWLOOM_IDENTITY_MAIL_SOURCE_HOURLY_LIMIT"),
		IdentityMailGlobalHourlyLimit:  v.GetInt("GLOWLOOM_IDENTITY_MAIL_GLOBAL_HOURLY_LIMIT"),
		CreditCommandRequestsPerMinute: v.GetInt("GLOWLOOM_CREDIT_COMMANDS_PER_MINUTE"),
		CreditCommandMaxAmountMicros:   v.GetInt64("GLOWLOOM_CREDIT_MAX_AMOUNT_MICROS"),
		CreditCommandMaxDailyMicros:    v.GetInt64("GLOWLOOM_CREDIT_MAX_DAILY_AMOUNT_MICROS"),
	}
	callers, err := parseCreditServiceCallers(v.GetString("GLOWLOOM_CREDIT_SERVICE_CALLERS_JSON"))
	if err != nil {
		return Config{}, err
	}
	cfg.CreditServiceCallers = callers
	if err := cfg.configureStorage(v.GetString); err != nil {
		return Config{}, err
	}
	if err := cfg.validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// DiagnosticMode enables authenticated collection when the BFF credential is present.
func (c Config) DiagnosticMode() string {
	if c.LogMode != "" {
		return c.LogMode
	}
	if c.LogIngestToken != "" {
		return "kafka"
	}
	if c.Env == "local" {
		return "local"
	}
	return "off"
}

func (c Config) validate() error {
	if c.AIGatewayBusinessToken != "" && (c.AIGatewayConsumerSlots < 1 || c.AIGatewayConsumerSlots > 65536 || c.AIGatewayInteractiveReserved < 0 || c.AIGatewayInteractiveReserved >= c.AIGatewayConsumerSlots) {
		return fmt.Errorf("%w: invalid AI gateway consumer concurrency or interactive reserve", ErrInvalid)
	}
	switch c.DiagnosticMode() {
	case "off":
	case "local":
		if c.Env != "local" {
			return fmt.Errorf("%w: local diagnostics require the local environment", ErrInvalid)
		}
	case "kafka":
		if c.LogIngestToken == "" || c.KafkaBrokers == "" {
			return fmt.Errorf("%w: Kafka diagnostics require brokers and a log ingest token", ErrInvalid)
		}
	default:
		return fmt.Errorf("%w: invalid GLOWLOOM_LOG_MODE", ErrInvalid)
	}
	if n := len(c.MetricsToken); n != 0 && (n < 32 || n > 256) {
		return fmt.Errorf("%w: metrics token must contain 32 to 256 bytes", ErrInvalid)
	}
	if len(c.CredentialPublicKeyPEM) > 16384 || len(c.CredentialPrivateKeyPEM) > 16384 {
		return fmt.Errorf("%w: conflicting or oversized credential key source", ErrInvalid)
	}
	if c.CanvasRuntimeURL != "" || c.CanvasRuntimeToken != "" {
		endpoint, err := url.Parse(c.CanvasRuntimeURL)
		if err != nil || endpoint.Scheme != "grpc" || endpoint.Hostname() == "" || endpoint.Port() == "" ||
			endpoint.User != nil || endpoint.Path != "" || endpoint.RawQuery != "" || endpoint.Fragment != "" || len(c.CanvasRuntimeToken) < 32 {
			return fmt.Errorf("%w: invalid internal canvas runtime configuration", ErrInvalid)
		}
	}
	if c.CanvasAuthorityToken != "" && len(c.CanvasAuthorityToken) < 32 {
		return fmt.Errorf("%w: invalid GLOWLOOM_CANVAS_AUTHORITY_TOKEN", ErrInvalid)
	}
	if c.AIGatewayOrigin != "" {
		endpoint, err := url.Parse(c.AIGatewayOrigin)
		if err != nil || endpoint.Host == "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") ||
			endpoint.User != nil || (endpoint.Path != "" && endpoint.Path != "/") || endpoint.RawQuery != "" || endpoint.Fragment != "" {
			return fmt.Errorf("%w: invalid GLOWLOOM_AI_GATEWAY_ORIGIN", ErrInvalid)
		}
	}
	if c.AIGatewayOrigin != "" || c.AIGatewayServiceToken != "" || c.AIGatewayBusinessToken != "" {
		if c.AIGatewayOrigin == "" || strings.TrimRight(c.AIGatewayOrigin, "/") == strings.TrimRight(c.AgentOrigin, "/") {
			return fmt.Errorf("%w: independent AI gateway origin required", ErrInvalid)
		}
		for _, token := range []string{c.AIGatewayServiceToken, c.AIGatewayBusinessToken} {
			if len(token) < 32 || token == c.AgentServiceToken || token == c.AgentBusinessToken || token == c.CanvasServiceToken || token == c.CanvasRuntimeToken || token == c.CanvasAuthorityToken || c.AIGatewayBusinessToken == c.AIGatewayServiceToken {
				return fmt.Errorf("%w: independent AI gateway credentials required", ErrInvalid)
			}
		}
	}
	if c.CanvasHTTPOrigin != "" {
		endpoint, err := url.Parse(c.CanvasHTTPOrigin)
		if err != nil || endpoint.Host == "" || (endpoint.Scheme != "http" && endpoint.Scheme != "https") ||
			endpoint.User != nil || (endpoint.Path != "" && endpoint.Path != "/") || endpoint.RawQuery != "" || endpoint.Fragment != "" {
			return fmt.Errorf("%w: invalid GLOWLOOM_CANVAS_HTTP_ORIGIN", ErrInvalid)
		}
	}
	if c.CanvasLifecycleOrigin != "" {
		endpoint, err := url.Parse(c.CanvasLifecycleOrigin)
		if err != nil || endpoint.Host == "" || (endpoint.Scheme != "grpc" && endpoint.Scheme != "grpcs") ||
			endpoint.User != nil || endpoint.Path != "" || endpoint.RawQuery != "" || endpoint.Fragment != "" ||
			len(c.CanvasServiceToken) < 32 || c.CanvasServiceToken == c.CanvasAuthorityToken || c.CanvasServiceToken == c.CanvasRuntimeToken ||
			c.CanvasServiceToken == c.AgentBusinessToken || c.CanvasServiceToken == c.AgentServiceToken {
			return fmt.Errorf("%w: invalid Canvas lifecycle configuration", ErrInvalid)
		}
	}

	if err := c.ValidateIdentitySession(); err != nil {
		return err
	}

	if n := len(c.LogIngestToken); n != 0 && (n < 32 || n > 256) {
		return fmt.Errorf("%w: log ingest token must contain 32 to 256 bytes", ErrInvalid)
	}
	if len(c.IdentityKey) > 4096 {
		return fmt.Errorf("%w: identity key configuration too large", ErrInvalid)
	}
	for _, limit := range []int{c.IdentityMailSourceHourlyLimit, c.IdentityMailGlobalHourlyLimit} {
		if limit < 0 || limit > 1000000 {
			return fmt.Errorf("%w: identity mail limit outside 0..1000000", ErrInvalid)
		}
	}
	if c.CreditCommandRequestsPerMinute < 0 || c.CreditCommandRequestsPerMinute > 1000000 || c.CreditCommandMaxAmountMicros < 0 || c.CreditCommandMaxDailyMicros < 0 {
		return fmt.Errorf("%w: credit command limits must be nonnegative and within supported range", ErrInvalid)
	}
	creditLimitsConfigured := c.CreditCommandMaxAmountMicros > 0 || c.CreditCommandMaxDailyMicros > 0
	if creditLimitsConfigured && (c.CreditCommandMaxAmountMicros == 0 || c.CreditCommandMaxDailyMicros == 0) {
		return fmt.Errorf("%w: credit command single and daily amount limits must be configured together", ErrInvalid)
	}
	if c.CreditCommandMaxAmountMicros > c.CreditCommandMaxDailyMicros {
		return fmt.Errorf("%w: credit command single amount limit cannot exceed the daily amount limit", ErrInvalid)
	}
	if len(c.CreditServiceCallers) > 0 && (c.CreditCommandRequestsPerMinute < 1 || !creditLimitsConfigured) {
		return fmt.Errorf("%w: credit command callers require request and amount limits", ErrInvalid)
	}
	if err := validateCreditServiceCallers(c.CreditServiceCallers); err != nil {
		return err
	}
	if c.SMTPEnabled && (c.SMTPHost == "" || c.SMTPPort < 1 || c.SMTPPort > 65535 || (c.SMTPTLSMode != "tls" && c.SMTPTLSMode != "starttls") || c.SMTPFromEmail == "" || (c.SMTPUsername == "") != (c.SMTPPassword == "")) {
		return fmt.Errorf("%w: SMTP requires host, port, TLS, sender and paired credentials", ErrInvalid)
	}
	depthValues := []string{c.VideoDepthPythonPath, c.VideoDepthSourceDir, c.VideoDepthModelPath, c.VideoDepthDevice}
	depthConfigured := 0
	for _, value := range depthValues {
		if value != "" {
			depthConfigured++
		}
	}
	if depthConfigured != 0 {
		if depthConfigured != len(depthValues) {
			return fmt.Errorf("%w: video depth requires Python, source, model and device together", ErrInvalid)
		}
		for _, path := range depthValues[:3] {
			if !filepath.IsAbs(path) {
				return fmt.Errorf("%w: video depth runtime paths must be absolute", ErrInvalid)
			}
		}
		if c.VideoDepthDevice != "mps" {
			return fmt.Errorf("%w: video depth requires the verified mps device profile", ErrInvalid)
		}
	}
	if (c.CredentialPublicKeyPEM == "") != (c.CredentialKeyID == "") || len(c.CredentialKeyID) > 128 {
		return fmt.Errorf("%w: credential public key file and key ID must be configured together", ErrInvalid)
	}
	if !validEnvs[c.Env] {
		return fmt.Errorf("%w: GLOWLOOM_ENV=%q, want local|staging|prod", ErrInvalid, c.Env)
	}
	if !validLogLevels[c.LogLevel] {
		return fmt.Errorf("%w: GLOWLOOM_LOG_LEVEL=%q, want debug|info|warn|error", ErrInvalid, c.LogLevel)
	}
	if c.HTTPAddr == "" {
		return fmt.Errorf("%w: GLOWLOOM_HTTP_ADDR is empty", ErrInvalid)
	}
	if c.WorkerHealthAddr == "" {
		return fmt.Errorf("%w: GLOWLOOM_WORKER_HEALTH_ADDR is empty", ErrInvalid)
	}
	if c.RelayHealthAddr == "" {
		return fmt.Errorf("%w: GLOWLOOM_RELAY_HEALTH_ADDR is empty", ErrInvalid)
	}
	return nil
}

func parseCreditServiceCallers(raw string) ([]CreditServiceCaller, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if len(raw) > 16384 {
		return nil, fmt.Errorf("%w: credit service caller configuration too large", ErrInvalid)
	}
	decoder := json.NewDecoder(bytes.NewBufferString(raw))
	decoder.DisallowUnknownFields()
	var callers []CreditServiceCaller
	if err := decoder.Decode(&callers); err != nil {
		return nil, fmt.Errorf("%w: invalid credit service caller configuration", ErrInvalid)
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, fmt.Errorf("%w: trailing credit service caller configuration", ErrInvalid)
	}
	if err := validateCreditServiceCallers(callers); err != nil {
		return nil, err
	}
	return callers, nil
}

func validateCreditServiceCallers(callers []CreditServiceCaller) error {
	if len(callers) > 64 {
		return fmt.Errorf("%w: too many credit service callers", ErrInvalid)
	}
	callerIDs := make(map[string]struct{}, len(callers))
	for _, caller := range callers {
		if !validCreditCallerToken(caller.ID, 80) || len(caller.Scopes) == 0 || len(caller.Scopes) > 256 || len(caller.Actions) == 0 || len(caller.Actions) > 6 || len(caller.Keys) == 0 || len(caller.Keys) > 4 {
			return fmt.Errorf("%w: incomplete credit service caller", ErrInvalid)
		}
		if _, exists := callerIDs[caller.ID]; exists {
			return fmt.Errorf("%w: duplicate credit service caller", ErrInvalid)
		}
		callerIDs[caller.ID] = struct{}{}
		scopes := make(map[string]struct{}, len(caller.Scopes))
		for _, scope := range caller.Scopes {
			if !validUUID(scope) {
				return fmt.Errorf("%w: invalid credit service scope mapping", ErrInvalid)
			}
			if _, exists := scopes[scope]; exists {
				return fmt.Errorf("%w: duplicate credit service scope mapping", ErrInvalid)
			}
			scopes[scope] = struct{}{}
		}
		actions := make(map[string]struct{}, len(caller.Actions))
		for _, action := range caller.Actions {
			switch action {
			case "read", "grant", "debit", "freeze", "commit", "release":
			default:
				return fmt.Errorf("%w: invalid credit service action mapping", ErrInvalid)
			}
			if _, exists := actions[action]; exists {
				return fmt.Errorf("%w: duplicate credit service action mapping", ErrInvalid)
			}
			actions[action] = struct{}{}
		}
		keys := make(map[string]struct{}, len(caller.Keys))
		for _, key := range caller.Keys {
			if !validCreditCallerToken(key.ID, 80) || len(key.Secret) < 32 || len(key.Secret) > 256 || strings.TrimSpace(key.Secret) != key.Secret || strings.ContainsAny(key.Secret, "\r\n\t ") {
				return fmt.Errorf("%w: invalid credit service key", ErrInvalid)
			}
			if _, exists := keys[key.ID]; exists {
				return fmt.Errorf("%w: duplicate credit service key ID", ErrInvalid)
			}
			keys[key.ID] = struct{}{}
		}
	}
	return nil
}

func validCreditCallerToken(value string, maxLength int) bool {
	if value == "" || len(value) > maxLength {
		return false
	}
	for _, r := range value {
		valid := r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-'
		if !valid {
			return false
		}
	}
	return true
}

func validUUID(value string) bool {
	if len(value) != 36 || value[8] != '-' || value[13] != '-' || value[18] != '-' || value[23] != '-' {
		return false
	}
	for index, r := range value {
		if index == 8 || index == 13 || index == 18 || index == 23 {
			continue
		}
		validHex := r >= '0' && r <= '9' || r >= 'a' && r <= 'f'
		if !validHex {
			return false
		}
	}
	return true
}

// ValidatePublicOrigin requires a configured browser origin, HTTPS outside local development.
func ValidatePublicOrigin(origin, env string) error {
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || (u.Scheme != "http" && u.Scheme != "https") {
		return fmt.Errorf("%w: GLOWLOOM_PUBLIC_ORIGIN must be an exact HTTP origin", ErrInvalid)
	}
	if u.Scheme == "http" && (env != "local" || (u.Hostname() != "localhost" && u.Hostname() != "127.0.0.1" && u.Hostname() != "::1")) {
		return fmt.Errorf("%w: HTTP public origin is local-loopback only", ErrInvalid)
	}
	return nil
}
