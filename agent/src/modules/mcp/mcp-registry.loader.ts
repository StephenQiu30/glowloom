import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {z} from 'zod';
import {
  OfficialMcpClient,
  type MCPClient,
  type McpExecutableTool,
} from '../../infrastructure/go-business/business-mcp.client.js';
import {resolveJsonSchema} from '../../common/json-schema.helper.js';
import {
  DomainError,
  domainToolName,
  domainToolInputSchema,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';

const endpoint = z.url().refine(value => {
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    !url.hash &&
    !url.search &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['127.0.0.1', '[::1]'].includes(url.hostname)))
  );
});
const replay = z.enum(['safe', 'idempotent', 'unsafe']);
const server = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,23}$/)
    .refine(id => id !== 'glowloom'),
  url: endpoint,
  projects: z.array(z.uuid()).min(1),
  bearerEnv: z
    .string()
    .regex(/^GLOWLOOM_EXTERNAL_MCP_[A-Z0-9_]+$/)
    .optional(),
  tools: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
        replay: replay.optional(),
        roles: z
          .array(
            z.enum([
              'producer',
              'scriptwriter',
              'asset_director',
              'production',
              'continuity_reviewer',
            ]),
          )
          .min(1),
      }),
    )
    .min(1)
    .refine(tools => new Set(tools.map(t => t.name)).size === tools.length),
});
const registry = z.strictObject({
  servers: z
    .array(server)
    .refine(servers => new Set(servers.map(s => s.id)).size === servers.length),
});
type Server = z.infer<typeof server>;
type Contract = DomainSnapshot['contract'];

function revision(service: Server) {
  return createHash('sha256').update(JSON.stringify(service)).digest('hex');
}

export class McpServiceRegistry {
  constructor(private readonly file?: string) {}

  private async available(project: string) {
    if (!this.file) return [];
    try {
      const data: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      return registry
        .parse(data)
        .servers.filter(service => service.projects.includes(project));
    } catch {
      throw new DomainError(
        'domain_dependency_unavailable',
        '无法读取有效的 MCP 服务登记文件。',
      );
    }
  }

  async pin(contract: Contract, project: string, allowPartial: boolean) {
    const dependencies = contract.tools.filter(
      t => t.server && t.server !== 'glowloom',
    );
    if (!dependencies.length) return undefined;
    const services = await this.available(project);
    const pins: Record<string, string> = Object.create(null);
    for (const dep of dependencies) {
      const service = services.find(
        s => s.id === dep.server && s.tools.some(t => t.name === dep.name),
      );
      if (service) pins[service.id] = revision(service);
      else if (!(allowPartial && dep.optional))
        throw new DomainError(
          'domain_dependency_unavailable',
          '未注册或未授权的 MCP 工具：' + domainToolName(dep),
        );
    }
    return pins;
  }

  /** Capture the approved remote schema at admission; execution compares a fresh discovery. */
  async pinExternalSchemas(
    domain: DomainSnapshot,
    project: string,
    timeout: number,
  ) {
    if (!domain.mcpBindings) return;
    const clients: MCPClient[] = [];
    try {
      const tools = await this.discover(domain, project, clients, timeout);
      for (const dependency of domain.contract.tools) {
        if (!dependency.server || dependency.server === 'glowloom') continue;
        const name = domainToolName(dependency);
        const resource = tools[name];
        if (!resource) {
          if (dependency.optional && domain.allowPartial) continue;
          throw new DomainError(
            'domain_dependency_unavailable',
            '外部只读工具不可用：' + name,
          );
        }
        dependency.inputSchema = domainToolInputSchema.parse(
          resolveJsonSchema(resource.inputSchema),
        );
      }
    } finally {
      await Promise.allSettled(clients.map(client => client.disconnect()));
    }
  }

  async authorize(
    pins: NonNullable<DomainSnapshot['mcpBindings']>,
    project: string,
  ) {
    const services = await this.available(project);
    return Object.entries(pins).map(([id, hash]) => {
      const service = services.find(s => s.id === id);
      if (!service || revision(service) !== hash)
        throw new DomainError(
          'domain_access_revoked',
          'MCP 服务已变更或撤权：' + id,
        );
      return service;
    });
  }

  async discover(
    domain: DomainSnapshot,
    project: string,
    clients: MCPClient[],
    timeout: number,
  ) {
    const available: Record<string, McpExecutableTool> = Object.create(null);
    if (!domain.mcpBindings) return available;
    const services = await this.authorize(domain.mcpBindings, project);
    await Promise.all(
      services.map(async service => {
        const token = service.bearerEnv && process.env[service.bearerEnv];
        if (service.bearerEnv && !token) return;
        const client = new OfficialMcpClient({
          id: 'external-' + service.id,
          timeout,
          // An external origin receives only its dedicated credential.
          servers: {
            [service.id]: {
              url: new URL(service.url),
              requestInit: {
                redirect: 'error',
                headers: token ? {Authorization: 'Bearer ' + token} : {},
              },
            },
          },
        });
        clients.push(client);
        const tools: Awaited<ReturnType<typeof client.listTools>> = await client
          .listTools()
          .catch(() => ({}));
        for (const [key, tool] of Object.entries(tools)) {
          const grant = service.tools.find(
            t => key === service.id + '_' + t.name,
          );
          const dependency =
            grant &&
            domain.contract.tools.find(
              t => t.server === service.id && t.name === grant.name,
            );
          if (!dependency || !grant || !tool) continue;
          const metadata = z
            .object({
              annotations: z
                .object({
                  readOnlyHint: z.boolean().optional(),
                  destructiveHint: z.boolean().optional(),
                })
                .optional(),
              _meta: z
                .object({
                  effect: z.string().optional(),
                  replay: replay.optional(),
                  'glowloom.dev/capability': z.object({replay}).optional(),
                })
                .optional(),
            })
            .safeParse(tool.mcp ?? {});
          if (
            !metadata.success ||
            (metadata.data.annotations?.readOnlyHint !== true &&
              metadata.data._meta?.effect !== 'read') ||
            metadata.data.annotations?.readOnlyHint === false ||
            metadata.data.annotations?.destructiveHint ||
            (metadata.data._meta?.effect &&
              metadata.data._meta.effect !== 'read')
          )
            continue;
          available[domainToolName(dependency)] = {
            ...tool,
            mcp: {
              _meta: {
                effect: 'read',
                roles: grant.roles,
                replay:
                  metadata.data._meta?.replay === 'unsafe' ||
                  metadata.data._meta?.['glowloom.dev/capability']?.replay ===
                    'unsafe'
                    ? 'unsafe'
                    : (grant.replay ?? 'unsafe'),
              },
            },
          };
        }
      }),
    );
    return available;
  }
}
