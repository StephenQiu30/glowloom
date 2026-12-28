import {z} from 'zod';

export const SPECIALIST_ROLES = [
  'scriptwriter',
  'asset_director',
  'production',
  'continuity_reviewer',
] as const;

export const AGENT_ROLES = ['producer', ...SPECIALIST_ROLES] as const;

export const specialistRoleSchema = z.enum(SPECIALIST_ROLES);
export type SpecialistRole = z.infer<typeof specialistRoleSchema>;

export const agentRoleSchema = z.enum(AGENT_ROLES);
export type AgentRole = z.infer<typeof agentRoleSchema>;
