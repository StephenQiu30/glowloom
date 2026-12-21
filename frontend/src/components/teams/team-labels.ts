const roles: Record<string, string> = {
  team_owner: "所有者",
  team_admin: "团队管理员",
  viewer: "只读成员",
  member: "普通成员",
};
const statuses: Record<string, string> = {
  active: "正常",
  suspended: "已停用",
  removed: "已移出",
  archived: "已归档",
  pending: "待接受",
  accepted: "已接受",
  declined: "已拒绝",
  revoked: "已撤销",
  cancelled: "已撤销",
  expired: "已过期",
};

export function teamRoleLabel(role: string) {
  return roles[role] ?? role;
}
export function teamStatusLabel(status: string) {
  return statuses[status] ?? status;
}

export function isTeamManager(role?: string) {
  return role === "team_owner" || role === "team_admin";
}

export function canManageMember(
  team: API.TeamView,
  member: API.TeamMemberView,
  actorID?: string,
) {
  return (
    team.capabilities.includes("members:manage") &&
    isTeamManager(team.role) &&
    member.user_id !== actorID &&
    member.status !== "removed" &&
    member.revision !== undefined &&
    (member.role === "member" ||
      member.role === "viewer" ||
      (member.role === "team_admin" && team.role === "team_owner"))
  );
}
