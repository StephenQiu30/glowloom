import { expect, it } from '@jest/globals';
import { mediaPlanningContext } from '../src/modules/session/media-planning.helper.js';

it('grounds automatic selection in the project catalog and retains independent manual fields', () => {
  const pin = {
    image: {
      model_key: 'portrait',
      release_id: '87279437-17ff-4a76-acab-e75855cb4152',
      params: { aspect_ratio: '9:16' },
    },
    video: { params: { resolution: '1080p' } },
  };
  const tools = ['glowloom_catalog_models', 'glowloom_operation_batch_quote'];
  expect(mediaPlanningContext({}, [])).toBe('');
  expect(mediaPlanningContext(pin, [])).not.toContain('operation_quote');
  expect(mediaPlanningContext(pin, [])).toContain(JSON.stringify(pin));
  expect(mediaPlanningContext(undefined, tools)).toBe('');
  expect(mediaPlanningContext({}, tools)).toContain('catalog_models');
  expect(mediaPlanningContext(pin, tools)).toContain(JSON.stringify(pin));
  expect(mediaPlanningContext(pin, tools)).toContain('operation_batch_quote');
});
