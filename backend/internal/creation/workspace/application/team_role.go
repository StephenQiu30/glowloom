package application

// Team roles are exclusive per membership. The platform role never implies one.
const (
	TeamOwner      = "team_owner"
	TeamAdmin      = "team_admin"
	TeamMemberRole = "member"
	TeamViewer     = "viewer"
)

func assignableRole(role string) bool {
	return role == TeamAdmin || role == TeamMemberRole || role == TeamViewer
}

func validRole(role string) bool {
	return role == TeamOwner || assignableRole(role)
}

// ManagesTeam includes the owner for ordinary governance, even when viewing
// the directory of an archived team. Mutations also require a writable team.
func (t Team) ManagesTeam() bool {
	return t.ActorRole == TeamOwner || t.ActorRole == TeamAdmin
}

// Writable returns the current actor's ability to create, independently of balance.
func (t Team) Writable() bool {
	return t.Status == "active" && !t.GovernanceBlocked && validRole(t.ActorRole) && t.ActorRole != TeamViewer
}

// CanManageRole never permits assigning ownership through a member mutation.
func (t Team) CanManageRole(role string) bool {
	return t.ManagesTeam() && assignableRole(role) && (role != TeamAdmin || t.ActorRole == TeamOwner)
}
