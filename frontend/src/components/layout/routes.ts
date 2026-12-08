/** 全站主稿对应的设计入口；业务可用性由真实服务决定。 */
export const screens = [
  { id: "notifications", name: "通知中心", node: "4109:136868", group: "账号" },
  {
    id: "platform/notifications",
    name: "通知管理",
    node: "4108:128603",
    group: "管理",
    adminSection: "notifications",
  },
  { id: "conversations", name: "对话", node: "3494:92779", group: "创作" },
  { id: "home", name: "创作", node: "4186:142205", group: "创作" },
  { id: "explore", name: "探索", node: "4186:142460", group: "创作" },
  { id: "canvas-home", name: "画布", group: "创作" },
  { id: "ai-tools", name: "AI工具", node: "4186:142356", group: "创作" },
  { id: "projects", name: "我的画布", node: "3713:110684", group: "创作" },
  { id: "canvas", name: "画布", node: "4170:141815", group: "创作" },
  { id: "assets", name: "资产和主体", node: "4186:142399", group: "创作" },
  { id: "subjects", name: "主体", node: "3713:110935", group: "创作" },
  {
    id: "motion-studio",
    name: "动效工作室",
    node: "4166:141667",
    group: "创作",
  },
  {
    id: "marketing-studio",
    name: "营销工作室",
    node: "4166:141836",
    group: "创作",
  },
  { id: "short-drama", name: "短剧工作室", node: "4166:140819", group: "创作" },
  { id: "login", name: "登录", node: "4099:126474", group: "账号" },
  { id: "register", name: "注册", node: "4099:126511", group: "账号" },
  { id: "reset-password", name: "修改密码", node: "1467:11857", group: "账号" },
  { id: "teams", name: "团队", node: "3393:73660", group: "账号" },
  { id: "invitations", name: "邀请与授权", node: "3393:73935", group: "账号" },
  {
    id: "platform/teams",
    name: "平台团队",
    node: "4108:127110",
    group: "管理",
    adminSection: "teams",
  },
  {
    id: "platform/billing",
    name: "平台账务",
    group: "管理",
    adminSection: "platform-billing",
  },
  { id: "account", name: "个人空间", node: "4166:141002", group: "账号" },
  { id: "billing", name: "积分与会员", node: "4166:141347", group: "账号" },
  {
    id: "users",
    name: "用户管理",
    node: "4108:126578",
    group: "管理",
    adminSection: true,
  },
  {
    id: "providers",
    name: "AI 服务接入",
    node: "4146:137773",
    group: "管理",
    adminAliasFor: "models",
  },
  {
    id: "models",
    name: "AI 服务",
    node: "4146:137978",
    group: "管理",
    adminSection: true,
  },
  {
    id: "audit",
    name: "审计日志",
    node: "4108:129597",
    group: "管理",
    adminAliasFor: "log-center",
  },
  {
    id: "platform/logs",
    name: "日志与诊断",
    group: "管理",
    adminSection: "log-center",
  },
  {
    id: "health",
    name: "运行诊断",
    node: "4108:129086",
    group: "管理",
    adminAliasFor: "log-center",
  },
  { id: "bible", name: "主体", node: "3713:110935", group: "创作" },
  {
    id: "platform/analytics",
    name: "数据分析中心",
    group: "管理",
    adminSection: "analytics",
  },
  {
    id: "platform/agent-governance",
    name: "Agent 治理",
    group: "管理",
    adminSection: "agent-governance",
  },
  { id: "analytics", name: "数据分析", node: "3993:119616", group: "创作" },
] as const;
type ScreenDefinition = (typeof screens)[number];
export type Screen = ScreenDefinition["id"];
export type AdminNavigationScreen = Extract<
  ScreenDefinition,
  { adminSection: string | true }
>["id"];
const screensById = new Map(screens.map((screen) => [screen.id, screen]));
export function screenHref(screen: Screen) {
  if (screen === "home") return "/";
  if (screensById.get(screen)?.group === "管理") {
    return `/admin/${screen.replace(/^platform\//, "")}`;
  }
  return `/${screen}`;
}

export const adminRedirects = [
  { source: "/admin", destination: screenHref("users"), permanent: true },
  ...screens
    .filter(
      (screen) =>
        screen.group === "管理" &&
        screen.id !== "platform/analytics" &&
        screen.id !== "platform/teams",
    )
    .map(({ id }) => ({
      source: `/${id}/:path*`,
      destination: `${screenHref(id)}/:path*`,
      permanent: true,
    })),
];

/** Match exact routes before nested routes; never treat / as a prefix of every page. */
export function resolveScreen(pathname: string) {
  return (
    screens.find((screen) => screenHref(screen.id) === pathname) ??
    screens.find(
      (screen) =>
        screen.id !== "home" &&
        pathname.startsWith(`${screenHref(screen.id)}/`),
    )
  );
}

export function requiresPlatformAdmin(screen: Screen) {
  if (screen === "platform/logs" || screen === "platform/analytics")
    return false; // The API also supports explicitly delegated diagnostic roles.
  const route = screensById.get(screen);
  return !!route && ("adminSection" in route || "adminAliasFor" in route);
}

export function resolveAdminSection(screen: Screen) {
  const route = screensById.get(screen);
  if (route && "adminSection" in route) {
    return route.adminSection === true ? route.id : route.adminSection;
  }
  if (route && "adminAliasFor" in route) return route.adminAliasFor;
  return undefined;
}

export type AdminSection = NonNullable<ReturnType<typeof resolveAdminSection>>;

export function isResourceUUID(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
