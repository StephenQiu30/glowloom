const roles: Record<string, string> = {
  team_admin: "团队管理员",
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
