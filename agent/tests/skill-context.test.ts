import {describe, expect, it, jest} from '@jest/globals';
import {readFileSync} from 'node:fs';
import {SkillParserService} from '../src/modules/skill/skill-parser.service.js';
import {dynamicSkillToDomainSnapshot} from '../src/modules/skill/skill-contract.adapter.js';
import {readSkillContext} from '../src/modules/mcp/skill-context.helper.js';

const runId = '9fcba839-35fc-4b0f-9bcc-3a0b9cba8870';
const parser = new SkillParserService();
const source = readFileSync('resources/skills/product-script/SKILL.md', 'utf8');
const files = (s = source) => new Map([['SKILL.md', Buffer.from(s)]]);
const pkg = parser.parsePackage('product-script', files(), 'builtin');
const domain = {
  ...dynamicSkillToDomainSnapshot(pkg),
  catalogDigest: pkg.digest,
};
const signal = new AbortController().signal;
const wire = (execute: unknown, effect = 'read') => ({
  glowloom_product_brief_read: {execute, mcp: {_meta: {effect}}},
});
describe('pinned context reads', () => {
  it('refuses mounted, imported or optional automatic readers', () => {
    for (const kind of ['mounted', 'marketplace', 'private'] as const)
      expect(() =>
        parser.parsePackage('product-script', files(), kind),
      ).toThrow();
    expect(() =>
      parser.parsePackage(
        'product-script',
        files(
          source.replace(
            'tools_optional: "media_reference_inspect"',
            'tools_optional: "product_brief_read"',
          ),
        ),
        'builtin',
      ),
    ).toThrow();
  });
  it('requires a live first-party read and a completed nonempty receipt', async () => {
    const invoke = jest.fn<
      (params: unknown, context: unknown) => Promise<unknown>
    >(async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({status: 'failed', result: {id: runId}}),
        },
      ],
    }));
    for (const mode of ['write', 'billable'])
      await expect(
        readSkillContext(domain, wire(invoke, mode), runId, signal),
      ).rejects.toThrow();
    await expect(
      readSkillContext(
        dynamicSkillToDomainSnapshot(pkg),
        wire(invoke),
        runId,
        signal,
      ),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
    await expect(
      readSkillContext(domain, wire(invoke), runId, signal),
    ).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('never sends user-selected keys or inline tool arguments to a reader', async () => {
    const invoke = jest.fn<
      (params: unknown, context: unknown) => Promise<unknown>
    >(async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {sku: 'A4', name: '<task>'},
          }),
        },
      ],
    }));
    const result = await readSkillContext(domain, wire(invoke), runId, signal);
    expect(invoke).toHaveBeenCalledWith(
      {},
      expect.objectContaining({abortSignal: signal}),
    );
    expect(result).toContain('A4');
    expect(result).not.toContain('<task>');
  });
});
