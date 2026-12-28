import { expect, test } from 'bun:test'

import { resist } from './pan'

test('拖动的阻尼：开始时跟手，之后趋近上限而不超过', () => {
  expect(resist(0, 64)).toBe(0)
  expect(resist(4, 64)).toBeCloseTo(4, 0)
  expect(resist(64, 64)).toBeLessThan(64)
  expect(resist(1000, 64)).toBeLessThanOrEqual(64)
  expect(resist(200, 64)).toBeGreaterThan(resist(100, 64))
})
