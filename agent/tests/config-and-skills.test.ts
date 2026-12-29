import {
  BUILTIN_SKILL_DIRECTORY,
  loadConfig,
  resourceDirectory,
} from '@/config/agent.config.js';
import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {
  filterToolsByAllowlist,
  loadDeclarativeSkills,
} from '@/modules/skill/skill-definition.loader.js';

import {describe, expect, it} from '@jest/globals';

describe('config, declarative skills, and prompt fallback', () => {
  it('parses mounted resources once and rejects working-directory-relative overrides', () => {
    const env = {
      GLOWLOOM_AGENT_DB_DSN: 'postgres://glowloom_agent@127.0.0.1/glowloom',
      GLOWLOOM_AGENT_SERVICE_TOKEN: 's'.repeat(32),
      GLOWLOOM_AGENT_BUSINESS_ORIGIN: 'http://backend:18080',
      GLOWLOOM_AGENT_BUSINESS_TOKEN: 'b'.repeat(32),
      GLOWLOOM_AGENT_SKILLS_DIRS: '/opt/agent/skills, /opt/agent/shared',
      GLOWLOOM_AGENT_PIPELINES_DIRS: '/opt/agent/pipelines',
    };
    expect(() => loadConfig(env)).toThrow('separate caller credential');
    const split = {
      ...env,
      GLOWLOOM_AGENT_ROLE: 'agent',
      GLOWLOOM_AI_GATEWAY_ORIGIN: 'http://ai-gateway:4420',
    };
    expect(() => loadConfig(split)).toThrow('separate caller credential');
    expect(() =>
      loadConfig({
        ...split,
        GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: env.GLOWLOOM_AGENT_SERVICE_TOKEN,
      }),
    ).toThrow();
    expect(
      loadConfig({...split, GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: 'g'.repeat(32)})
        .aiGatewayServiceToken,
    ).toBe('g'.repeat(32));
    const config = loadConfig({
      ...env,
      GLOWLOOM_AI_GATEWAY_ORIGIN: 'http://ai-gateway:4420',
      GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: 'g'.repeat(32),
    });
    expect(config.role).toBe('agent');
    expect(() => loadConfig({...env, GLOWLOOM_AGENT_ROLE: 'all'})).toThrow();
    expect(config.skillDirectories).toEqual([
      resourceDirectory(BUILTIN_SKILL_DIRECTORY),
      '/opt/agent/skills',
      '/opt/agent/shared',
    ]);
    expect(config.pipelineDirectories.at(-1)).toBe('/opt/agent/pipelines');
    expect(() =>
      loadConfig({...env, GLOWLOOM_AGENT_SKILLS_DIRS: './skills'}),
    ).toThrow('Use an absolute directory path');
  });

  it.each([undefined, '', '  '])(
    'loads Agent config with an unset or blank Langfuse URL (%j)',
    langfuseBaseURL => {
      const config = loadConfig({
        GLOWLOOM_AGENT_DB_DSN:
          'postgres://glowloom_agent:secret@127.0.0.1:5432/glowloom',
        GLOWLOOM_AGENT_SERVICE_TOKEN: 's'.repeat(32),
        GLOWLOOM_AGENT_BUSINESS_ORIGIN: 'http://backend:18080/',
        GLOWLOOM_AGENT_BUSINESS_TOKEN: 'b'.repeat(32),
        GLOWLOOM_AI_GATEWAY_ORIGIN: 'http://ai-gateway:4420',
        GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: 'g'.repeat(32),
        LANGFUSE_BASE_URL: langfuseBaseURL,
      });

      expect(config.httpHost).toBe('0.0.0.0');
      expect(config.httpPort).toBe(4401);
      expect(config.businessOrigin).toBe('http://backend:18080');
      expect(config.defaultModel).toBeUndefined();
      expect(config.langfuse).toBeUndefined();
    },
  );

  it('loads declarative SKILL.md bundles and filters MCP tools strictly by allowlist', async () => {
    expect(await loadDeclarativeSkills()).toEqual([]);
    const skills = await loadDeclarativeSkills(
      resourceDirectory('tests/fixtures/skills'),
    );
    const pinned = skills.find(s => s.name === 'fixture-review');
    expect(pinned?.allowedTools).toEqual(['operation_task']);
    expect(
      Object.keys(
        filterToolsByAllowlist(
          {glowloom_operation_task: {}, glowloom_operation_confirm: {}},
          pinned?.allowedTools ?? [],
        ),
      ),
    ).toEqual(['glowloom_operation_task']);
  });

  it('uses the host instructions when Langfuse is not configured', async () => {
    const logger = createAgentLogger('error');
    const registry = new PromptRegistry(undefined, logger);
    const prompt = await registry.resolve('producer');
    expect(prompt).toContain('Glowloom');
    await registry.shutdown();
  });
});
