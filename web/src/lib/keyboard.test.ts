import { expect, test } from 'vitest'

import { keyboardCovers } from './keyboard'

test('a software keyboard takes a large part of the visible area', () => {
  expect(keyboardCovers({ full: 745, visible: 410, scale: 1 })).toBe(true)
})

test('toolbars and the hardware keyboard bar are not a keyboard', () => {
  expect(keyboardCovers({ full: 745, visible: 690, scale: 1 })).toBe(false)
})

test('pinch zoom is not a keyboard', () => {
  expect(keyboardCovers({ full: 745, visible: 372.5, scale: 2 })).toBe(false)
})
