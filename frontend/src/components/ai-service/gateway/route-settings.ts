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
  if (
    settings.members.length < settings.maxAttempts ||
    settings.members.length > 32
  )
    return "请选择足够的成员，且不超过 32 个。";
  for (const m of settings.members) {
    const member = reviewed.find((option) => option.member_id === m.member_id);
    if (!member?.eligible || !member.credential_id)
      return "有成员的核验已失效，请移除该成员或重新核验。";
    if (unique.has(member.credential_id)) return "同一个凭据只能选择一次。";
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
export function memberName(m: API.GatewayReviewedOption) {
  return [
    m.channel_name ?? "未知渠道",
    m.credential_name || "凭据 " + (m.credential_id ?? "").slice(0, 8),
    m.upstream_id,
  ]
    .filter(Boolean)
    .join(" / ");
}
