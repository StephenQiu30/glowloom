package http

import (
	"net/url"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// TeamCreditView returns the caller’s effective quota or an authorized team overview.
type TeamCreditView struct {
	Manager    bool                   `json:"manager" binding:"required"`
	Available  string                 `json:"available" binding:"required"`
	Held       string                 `json:"held" binding:"required"`
	Members    []TeamMemberCreditView `json:"members" binding:"required"`
	Entries    []TeamCreditEntryView  `json:"entries" binding:"required"`
	NextCursor *uuid.UUID             `json:"next_cursor,omitempty"`
}

// TeamMemberCreditView combines a cumulative limit and the member’s current usage.
type TeamMemberCreditView struct {
	UserID   uuid.UUID `json:"user_id" binding:"required"`
	Revision string    `json:"revision" binding:"required"`
	Ceiling  *string   `json:"ceiling,omitempty"`
	Spent    string    `json:"spent" binding:"required"`
	Held     string    `json:"held" binding:"required"`
	Paused   bool      `json:"paused" binding:"required"`
}

// TeamCreditEntryView exposes accounting deltas without request content.
type TeamCreditEntryView struct {
	ID             uuid.UUID  `json:"id" binding:"required"`
	UserID         uuid.UUID  `json:"user_id" binding:"required"`
	ProjectID      *uuid.UUID `json:"project_id,omitempty"`
	RequestID      *uuid.UUID `json:"request_id,omitempty"`
	Kind           string     `json:"kind" binding:"required"`
	Capability     string     `json:"capability,omitempty"`
	State          string     `json:"state,omitempty"`
	AvailableDelta string     `json:"available_delta" binding:"required"`
	HeldDelta      string     `json:"held_delta" binding:"required"`
	SpentDelta     string     `json:"spent_delta" binding:"required"`
	CreatedAt      time.Time  `json:"created_at" binding:"required"`
}

// TeamCreditChangeRequest binds each action to a policy revision and a membership revision.
type TeamCreditChangeRequest struct {
	ExpectedRevision string  `json:"expected_revision" binding:"required"`
	MemberRevision   string  `json:"member_revision" binding:"required"`
	Action           string  `json:"action" binding:"required" enums:"set,add,clear,pause,resume"`
	Amount           *string `json:"amount,omitempty"`
	Reason           string  `json:"reason" binding:"required"`
}

func teamCreditFilter(raw string) (billing.TeamCreditFilter, error) {
	var f billing.TeamCreditFilter
	q, err := url.ParseQuery(raw)
	if err != nil {
		return f, application.ErrInvalidTeam
	}
	ids := map[string]*uuid.UUID{"user_id": &f.ActorID, "project_id": &f.ProjectID, "request_id": &f.RequestID, "cursor": &f.Cursor}
	for k, v := range q {
		if len(v) != 1 {
			return f, application.ErrInvalidTeam
		}
		switch k {
		case "from", "to":
			t, e := time.Parse(time.RFC3339Nano, v[0])
			if e != nil {
				return f, application.ErrInvalidTeam
			}
			if k == "from" {
				f.From = t
			} else {
				f.Until = t
			}
		case "limit":
			f.Limit, err = strconv.Atoi(v[0])
			if err != nil || f.Limit < 1 {
				return f, application.ErrInvalidTeam
			}
		default:
			id, e := uuid.Parse(v[0])
			if e != nil || id == uuid.Nil || ids[k] == nil {
				return f, application.ErrInvalidTeam
			}
			*ids[k] = id
		}
	}
	return f, nil
}

// @Summary getTeamCredits
// @ID getTeamCredits
// @Tags identity
// @Produce json
// @Param id path string true "Team UUID"
// @Param user_id query string false "Initiating account"
// @Param project_id query string false "Project UUID"
// @Param request_id query string false "Task UUID"
// @Param from query string false "Inclusive RFC3339 timestamp"
// @Param to query string false "Exclusive RFC3339 timestamp"
// @Param cursor query string false "Movement cursor"
// @Param limit query int false "Page size"
// @Success 200 {object} TeamCreditView
// @Failure 403 {object} httpapi.Problem
// @Router /api/teams/{id}/credits [get]
func (h *TeamHandler) credits(c *gin.Context) {
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	filter, err := teamCreditFilter(c.Request.URL.RawQuery)
	if err != nil {
		teamProblem(c, err)
		return
	}
	page, manager, err := h.teams.TeamCredits(c.Request.Context(), identityhttp.Principal(c), id, filter)
	if err != nil {
		teamProblem(c, err)
		return
	}
	amount := func(v int64) string { return strconv.FormatInt(v, 10) }
	out := TeamCreditView{Manager: manager, Available: amount(page.Available), Held: amount(page.Held), Members: []TeamMemberCreditView{}, Entries: []TeamCreditEntryView{}, NextCursor: page.Next}
	for _, m := range page.Members {
		v := TeamMemberCreditView{UserID: m.ActorID, Revision: amount(m.Revision), Spent: amount(m.Spent), Held: amount(m.Held), Paused: m.Paused}
		if m.Ceiling != nil {
			ceiling := amount(*m.Ceiling)
			v.Ceiling = &ceiling
		}
		out.Members = append(out.Members, v)
	}
	for _, e := range page.Entries {
		out.Entries = append(out.Entries, TeamCreditEntryView{ID: e.ID, UserID: e.ActorID, ProjectID: e.ProjectID, RequestID: e.RequestID, Kind: e.Kind, State: e.State, Capability: e.Capability, AvailableDelta: amount(e.AvailableDelta), HeldDelta: amount(e.HeldDelta), SpentDelta: amount(e.SpentDelta), CreatedAt: e.CreatedAt})
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(200, out)
}

// @Summary changeTeamMemberCredits
// @ID changeTeamMemberCredits
// @Tags identity
// @Accept json
// @Produce json
// @Param id path string true "Team UUID"
// @Param uid path string true "Member UUID"
// @Param body body TeamCreditChangeRequest true "Change"
// @Success 204
// @Failure 403 {object} httpapi.Problem
// @Failure 409 {object} httpapi.Problem
// @Router /api/teams/{id}/members/{uid}/credits [patch]
func (h *TeamHandler) changeCredits(c *gin.Context) {
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	user, ok := httpapi.PathUUID(c, "uid")
	if !ok {
		return
	}
	var in TeamCreditChangeRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	memberRevision, ok := teamRevision(c, in.MemberRevision)
	if !ok {
		return
	}
	key, err := uuid.Parse(c.GetHeader("Idempotency-Key"))
	rev, parseErr := strconv.ParseInt(in.ExpectedRevision, 10, 64)
	if err != nil || parseErr != nil || rev < 0 {
		teamProblem(c, application.ErrInvalidTeam)
		return
	}
	cmd := billing.CreditChange{ActorID: user, CommandID: key, Revision: rev, MemberRevision: memberRevision, Action: in.Action, Reason: in.Reason}
	if in.Amount != nil {
		n, err := strconv.ParseInt(*in.Amount, 10, 64)
		if err != nil || n < 0 || strconv.FormatInt(n, 10) != *in.Amount {
			teamProblem(c, application.ErrInvalidTeam)
			return
		}
		cmd.Amount = &n
	}
	if err := h.teams.ChangeCredit(c.Request.Context(), identityhttp.Principal(c), id, cmd); err != nil {
		teamProblem(c, err)
		return
	}
	c.Status(204)
}
