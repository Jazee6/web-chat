import { describe, expect, test } from 'vitest'
import { safeSlice } from 'shared/text'

describe('safeSlice', () => {
  test('短于上限时原样返回，超长截断不劈断 Emoji 代理对', () => {
    expect(safeSlice('hello', 10)).toBe('hello')
    expect(safeSlice('hello', 3)).toBe('hel')
    expect(safeSlice('hello', 0)).toBe('')
    // '😀' 占 2 个 UTF-16 码元；截断到 2 刚好落在高代理项，应回退 1 位
    expect(safeSlice('a😀b', 2)).toBe('a')
    expect(safeSlice('a😀b', 3)).toBe('a😀')
  })
})
