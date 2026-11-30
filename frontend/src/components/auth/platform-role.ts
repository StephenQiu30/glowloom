export const PLATFORM_ADMIN_ROLE = "platform_admin";

export function isPlatformAdmin(role: string | undefined): boolean {
  return role === PLATFORM_ADMIN_ROLE;
}
