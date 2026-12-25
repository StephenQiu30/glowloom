import {expect, it} from '@jest/globals';
import {gatewayTimeout} from '../src/modules/gateway/gateway-candidates.adapter.js';

it('normalizes gateway deadlines before SDK timer arithmetic', () => {
  expect(gatewayTimeout('180000')).toBe(180000);
  expect(gatewayTimeout(45000)).toBe(45000);
  expect(gatewayTimeout('999999999')).toBe(300000);
  expect(gatewayTimeout('invalid')).toBe(120000);
});
