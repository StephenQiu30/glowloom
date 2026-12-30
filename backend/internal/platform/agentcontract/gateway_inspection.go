package contract

import "time"

// GatewayPreviewInput only contains reviewed metadata, never key material.
type GatewayPreviewInput struct {
	Strategy       string                     `json:"strategy"`
	Seed           string                     `json:"seed"`
	ExpectedBusyMS int64                      `json:"expected_busy_ms"`
	Candidates     []*GatewayCandidateChannel `json:"candidates"`
}

// GatewayRouteEntry is a point-in-time estimate, not a lease.
type GatewayRouteEntry struct {
	Member            string  `json:"member"`
	Priority          int     `json:"priority"`
	Group             string  `json:"group"`
	FreeSlots         *int    `json:"freeSlots"`
	RemainingRequests *int    `json:"remainingRequests"`
	Capacity          float64 `json:"capacity"`
	Share             float64 `json:"share"`
	Binding           string  `json:"binding"`
	Status            string  `json:"status"`
}

// GatewayDecision is a preview or a persisted sampling decision.
type GatewayDecision struct {
	Instance   string              `json:"instance,omitempty"`
	AttemptNo  int                 `json:"attemptNo,omitempty"`
	ObservedAt time.Time           `json:"observedAt"`
	Order      []string            `json:"order"`
	Entries    []GatewayRouteEntry `json:"entries"`
}

// GatewayArrivalCount reports ingress attempts independently of logical requests.
type GatewayArrivalCount struct {
	CallerService string `json:"callerService"`
	Operation     string `json:"operation"`
	Outcome       string `json:"outcome"`
	HTTPStatus    *int   `json:"httpStatus"`
	Count         int64  `json:"count"`
}

// GatewayArrival contains only allowlisted technical ingress metadata.
type GatewayArrival struct {
	Instance          string     `json:"instance,omitempty"`
	ApplicationID     string     `json:"applicationId,omitempty"`
	EffectiveRPM      *int       `json:"effectiveRpm,omitempty"`
	TrafficClass      string     `json:"trafficClass,omitempty"`
	RetryAfterSeconds *int       `json:"retryAfterSeconds,omitempty"`
	IntegrationID     string     `json:"integrationId,omitempty"`
	ID                string     `json:"id"`
	CallerService     string     `json:"callerService"`
	Operation         string     `json:"operation"`
	Outcome           string     `json:"outcome"`
	HTTPStatus        *int       `json:"httpStatus"`
	ClientRequestID   string     `json:"clientRequestId,omitempty"`
	TraceID           string     `json:"traceId,omitempty"`
	CreatedAt         time.Time  `json:"createdAt"`
	FinishedAt        *time.Time `json:"finishedAt,omitempty"`
}

// GatewayCircuitState is scoped to one replica and a hashed endpoint and operation.
type GatewayCircuitState struct {
	Target     string    `json:"target"`
	State      string    `json:"state"`
	LastChange time.Time `json:"lastChange"`
	Fires      int       `json:"fires"`
	Failures   int       `json:"failures"`
	Rejects    int       `json:"rejects"`
	Successes  int       `json:"successes"`
}

// GatewayObservedAttempt is technical transport evidence, never an invoice.
type GatewayObservedAttempt struct {
	FirstContentMS  *int       `json:"firstContentMs,omitempty"`
	ID              string     `json:"id"`
	AttemptNo       int        `json:"attemptNo"`
	RouteID         string     `json:"routeId,omitempty"`
	MemberReleaseID string     `json:"memberReleaseId,omitempty"`
	UpstreamModelID string     `json:"upstreamModelId"`
	Status          string     `json:"status"`
	StartedAt       time.Time  `json:"startedAt"`
	FinishedAt      *time.Time `json:"finishedAt,omitempty"`
}

// GatewayDispatchObservation links decisions back to the authoritative request.
type GatewayDispatchObservation struct {
	ID               string                   `json:"id"`
	RequestID        string                   `json:"requestId"`
	FreezeID         string                   `json:"freezeId,omitempty"`
	Protocol         string                   `json:"protocol"`
	Status           string                   `json:"status"`
	SettlementStatus string                   `json:"settlementStatus"`
	CreatedAt        time.Time                `json:"createdAt"`
	UpdatedAt        time.Time                `json:"updatedAt"`
	CompletedAt      *time.Time               `json:"completedAt,omitempty"`
	Strategy         string                   `json:"strategy,omitempty"`
	Decisions        []GatewayDecision        `json:"decisions"`
	Attempts         []GatewayObservedAttempt `json:"attempts"`
}

// GatewayInspection is a bounded technical snapshot reported by one instance.
type GatewayInspection struct {
	AdmittedMinute   *int64                       `json:"admittedMinute,omitempty"`
	JournalAvailable bool                         `json:"journalAvailable"`
	Readiness        *GatewayReadiness            `json:"readiness,omitempty"`
	Protection       GatewayProtection            `json:"protection"`
	Instance         string                       `json:"instance"`
	ObservedAt       time.Time                    `json:"observedAt"`
	Since            time.Time                    `json:"since"`
	Counts           []GatewayArrivalCount        `json:"counts"`
	Recent           []GatewayArrival             `json:"recent"`
	Pending          int64                        `json:"pending"`
	Circuits         []GatewayCircuitState        `json:"circuits"`
	Dispatches       []GatewayDispatchObservation `json:"dispatches"`
}

// GatewayReadiness is sampled by the same process as the circuit state.
type GatewayReadiness struct {
	Ready      bool                     `json:"ready"`
	Failed     []string                 `json:"failed"`
	CheckedAt  time.Time                `json:"checkedAt"`
	ValidUntil time.Time                `json:"validUntil"`
	Checks     []GatewayDependencyCheck `json:"checks"`
}

// GatewayDependencyCheck reports a bounded probe, never its raw failure.
type GatewayDependencyCheck struct {
	Dependency string `json:"dependency"`
	OK         bool   `json:"ok"`
	DurationMS int    `json:"durationMs"`
}

// GatewayProtection reports actual Opossum settings and the Redis caller limit.
type GatewayProtection struct {
	LimiterVersion string `json:"limiterVersion"`
	BreakerVersion string `json:"breakerVersion"`
	ProbeVersion   string `json:"probeVersion"`
	ExecutionLimit int    `json:"executionLimit,omitempty"`
	CallerLimit    int    `json:"callerLimit"`
	MinimumSamples int    `json:"minimumSamples"`
	ErrorPercent   int    `json:"errorPercent"`
	WindowMS       int    `json:"windowMs"`
	ResetMS        int    `json:"resetMs"`
}

// GatewayExecutionLimit applies per authenticated execution group.
type GatewayExecutionLimit struct {
	RPM int `json:"rpm" binding:"required,min=1,max=1000000"`
}
