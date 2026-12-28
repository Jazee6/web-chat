import { expect, test } from 'vitest'
import { groupEdges } from './message-groups'

const row = (sender: string | null, divided = false) => ({ sender, divided })
const marks = (rows: ReturnType<typeof row>[]) => groupEdges(rows).map((e) => (e.first ? '[' : '') + (e.last ? ']' : ''))

test('consecutive messages from one sender form a group', () => {
  expect(marks([row('a'), row('a'), row('a'), row('b')])).toEqual(['[', '', ']', '[]'])
})

test('a divider above a message starts a new group', () => {
  expect(marks([row('a'), row('a', true), row('a')])).toEqual(['[]', '[', ']'])
})

test('notices split groups and never join each other', () => {
  expect(marks([row('a'), row(null), row(null), row('a')])).toEqual(['[]', '[]', '[]', '[]'])
})

test('an empty list has no groups', () => {
  expect(groupEdges([])).toEqual([])
})
