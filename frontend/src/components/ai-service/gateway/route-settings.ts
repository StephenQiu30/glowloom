export type RouteSettings = {
  strategy: string;
  maxAttempts: number;
  members: API.GatewayMember[];
};
export function currentSettings(
  directory: API.GatewayDirectory,
): RouteSettings {
  const service = directory.service;
  return {
    strategy: service?.strategy ?? "priority",
    maxAttempts: service?.max_attempts ?? 1,
    members: directory.members?.length
      ? directory.members.map((m) => ({ ...m }))
      : service?.primary_member_id
        ? [
            {
              member_id: service.primary_member_id,
              priority: 0,
              preference: 100,
            },
          ]
        : [],
  };
}
export function validatePolicy(
  settings: RouteSettings,
  reviewed: API.GatewayReviewedMember[],
) {
  const unique = new Set<string>();
  if (settings.members.length > 32) return "最多选择 32 条线路。";
  if (settings.members.length === 1 && settings.maxAttempts > 1)
    return "请再选一条线路，或关闭故障切换。";
  if (!settings.members.length) return "请选择至少一条线路。";
  for (const m of settings.members) {
    const member = reviewed.find((option) => option.member_id === m.member_id);
    if (!member?.eligible || !member.credential_id)
      return "请移除失效线路或重新核验。";
    if (unique.has(member.credential_id)) return "同一密钥只能选择一次。";
    unique.add(member.credential_id);
    if (
      !Number.isInteger(m.priority) ||
      (m.priority ?? -1) < 0 ||
      (m.priority ?? 0) > 10000 ||
      !Number.isInteger(m.preference) ||
      (m.preference ?? 0) < 1 ||
      (m.preference ?? 0) > 1000
    )
      return "优先级须为 0 至 10000，权重须为 1 至 1000。";
  }
  return "";
}
export function commandFor(
  settings: RouteSettings,
  s: API.GatewayService,
): API.GatewaySettings {
  return {
    model_id: s.model_id,
    strategy: settings.strategy,
    max_attempts: settings.maxAttempts,
    members: settings.members,
  };
}
export function optionKey(m: API.GatewayReviewedOption) {
  return m.route_id + "/" + m.credential_id;
}
function memberName(m: API.GatewayReviewedOption, code?: string) {
  return [
    m.channel_name ?? "未知渠道",
    m.credential_name === "默认密钥" ? null : m.credential_name,
    m.upstream_id === code || code?.endsWith("/" + m.upstream_id)
      ? null
      : m.upstream_id,
  ]
    .filter(Boolean)
    .join(" / ");
}

export function lineLabel(
  m: API.GatewayReviewedOption,
  options: API.GatewayReviewedOption[],
  code?: string,
) {
  const name = memberName(m, code);
  const same = options.filter((o) => memberName(o, code) === name);
  return same.length > 1 ? name + " · 线路 " + (same.indexOf(m) + 1) : name;
}
