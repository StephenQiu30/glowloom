import { loadConfig } from '../src/config.js';
import { PromptRegistry } from '../src/observability/langfuse.js';
import { createAgentLogger } from '../src/observability/logger.js';
import {
  filterToolsByAllowlist,
  loadDeclarativeSkills,
} from '../src/skills/loader.js';

import { describe, expect, it } from '@jest/globals';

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
    const config = loadConfig(env);
    expect(config.skillDirectories).toEqual([
      expect.stringMatching(/\/agent\/skills$/),
      '/opt/agent/skills',
      '/opt/agent/shared',
    ]);
    expect(config.pipelineDirectories.at(-1)).toBe('/opt/agent/pipelines');
    expect(() =>
      loadConfig({ ...env, GLOWLOOM_AGENT_SKILLS_DIRS: './skills' }),
    ).toThrow('Use an absolute directory path');
  });

  it.each([undefined, '', '  '])(
    'loads Agent config with an unset or blank Langfuse URL (%j)',
    (langfuseBaseURL) => {
      const config = loadConfig({
        GLOWLOOM_AGENT_DB_DSN:
          'postgres://glowloom_agent:secret@127.0.0.1:5432/glowloom',
        GLOWLOOM_AGENT_SERVICE_TOKEN: 's'.repeat(32),
        GLOWLOOM_AGENT_BUSINESS_ORIGIN: 'http://backend:18080/',
        GLOWLOOM_AGENT_BUSINESS_TOKEN: 'b'.repeat(32),
        LANGFUSE_BASE_URL: langfuseBaseURL,
      });

      expect(config.httpHost).toBe('0.0.0.0');
      expect(config.httpPort).toBe(4401);
      expect(config.grpcAddr).toBe('0.0.0.0:4402');
      expect(config.businessOrigin).toBe('http://backend:18080');
      expect(config.langfuse).toBeUndefined();
    },
  );

  it('loads declarative SKILL.md bundles and filters MCP tools strictly by allowlist', async () => {
    const skills = await loadDeclarativeSkills();
    expect(skills.length).toBeGreaterThanOrEqual(2);
    const scriptSkill = skills.find((s) => s.name === 'script-breakdown');
    expect(scriptSkill).toBeDefined();
    expect(scriptSkill?.allowedTools).toContain('read_project_script');

    const extraction = skills.find(
      (skill) => skill.name === 'chapter-asset-extraction',
    );
    expect(extraction?.allowedTools).toEqual([
      'search_project_evidence',
      'read_project_evidence',
    ]);

    const production = skills.find(
      (skill) => skill.name === 'short-drama-produce',
    );
    expect(production?.allowedTools).toEqual([
      'operation_quote',
      'operation_propose',
      'operation_batch_quote',
      'operation_batch_propose',
    ]);

    for (const skillName of [
      'character-turnaround-sheet',
      'grid-2x2-storyboard',
      'i2v-motion-prompting',
      'short-drama-storyboard',
    ]) {
      const preparation = skills.find((skill) => skill.name === skillName);
      expect(preparation?.allowedTools).toContain('search_project_evidence');
      expect(preparation?.allowedTools).toContain('read_project_evidence');
      expect(preparation?.allowedTools).not.toContain('operation_propose');
      expect(preparation?.allowedTools).not.toContain(
        'operation_batch_propose',
      );
      expect(
        preparation?.allowedTools.some((name) =>
          name.startsWith('media_submit_'),
        ),
      ).toBe(false);
    }

    const filtered = filterToolsByAllowlist(
      {
        glowloom_read_project_script: { name: 'read_project_script' },
        glowloom_submit_storyboard_generation: {
          name: 'submit_storyboard_generation',
        },
      },
      scriptSkill?.allowedTools ?? [],
    );
    expect(Object.keys(filtered)).toEqual(['glowloom_read_project_script']);
  });

  it('falls back to local prompts/ when Langfuse is not configured', async () => {
    const logger = createAgentLogger('error');
    const registry = new PromptRegistry(undefined, logger);
    const prompt = await registry.resolve('producer');
    expect(prompt).toContain('Producer');
    await registry.shutdown();
  });
});
