import { describe, expect, it } from 'vitest'
import { sortTabOrderAlphabetically } from './sort-tabs-alphabetically'

const tab = (id: string, label: string, isPinned = false, customLabel: string | null = null) => ({
  id,
  label,
  customLabel,
  isPinned
})

describe('sortTabOrderAlphabetically', () => {
  it('sorts case-insensitively and naturally, keeps pinned first, ignores status glyphs', () => {
    const tabs = [
      tab('a', 'tab 10'),
      tab('b', 'Tab 2'),
      tab('c', '✳ beta'),
      tab('d', 'zeta', true),
      tab('e', 'x', false, 'Alpha')
    ]
    expect(sortTabOrderAlphabetically(['a', 'b', 'c', 'd', 'e', 'gone'], tabs)).toEqual([
      'd',
      'e',
      'c',
      'b',
      'a',
      'gone'
    ])
  })

  it('keeps stored order for equal titles', () => {
    const tabs = [tab('x', 'same'), tab('y', 'Same')]
    expect(sortTabOrderAlphabetically(['y', 'x'], tabs)).toEqual(['y', 'x'])
  })
})

describe('sortTabOrderAlphabetically with a title resolver', () => {
  it('sorts by the resolved title, not the stored label', () => {
    const tabs = [
      { id: 'a', label: 'Terminal 2', customLabel: null, isPinned: false },
      { id: 'b', label: 'Logs', customLabel: null, isPinned: false }
    ]
    const resolve = (tab: { id: string; label: string }): string =>
      tab.id === 'a' ? 'Deploy' : tab.label
    expect(sortTabOrderAlphabetically(['b', 'a'], tabs, resolve)).toEqual(['a', 'b'])
  })
})
