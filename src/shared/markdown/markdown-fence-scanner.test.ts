import { describe, expect, it } from 'vitest'
import { createMarkdownFenceTracker, getMarkdownFenceRanges } from './markdown-fence-scanner'
import { markdownPlainText } from './markdown-plain-text'

describe('markdown closing fence suffix', () => {
  it('closes a fence when trailing spaces or tabs follow the closing marker', () => {
    const markdown = '```ts\nconst x = 1\n```\t \nAfter **code**.'
    const tracker = createMarkdownFenceTracker()

    expect(tracker.consume('```ts')).toBe(true)
    expect(tracker.insideFence).toBe(true)
    expect(tracker.consume('const x = 1')).toBe(false)
    expect(tracker.consume('```\t ')).toBe(true)
    expect(tracker.insideFence).toBe(false)

    expect(getMarkdownFenceRanges(markdown)).toEqual([[0, '```ts\nconst x = 1\n```\t \n'.length]])
    expect(markdownPlainText(markdown)).toBe('const x = 1 After code.')
  })

  it('does not close a fence when opposite fence characters immediately follow the marker', () => {
    const backtickDoc = '```md\n```~~~\nstill **code**\n```\nAfter **code**.'
    expect(getMarkdownFenceRanges(backtickDoc)).toEqual([
      [0, '```md\n```~~~\nstill **code**\n```\n'.length]
    ])
    expect(markdownPlainText(backtickDoc)).toBe('```~~~ still **code** After code.')

    const tildeDoc = '~~~md\n~~~```\nstill **code**\n~~~\nAfter **code**.'
    expect(getMarkdownFenceRanges(tildeDoc)).toEqual([
      [0, '~~~md\n~~~```\nstill **code**\n~~~\n'.length]
    ])
    expect(markdownPlainText(tildeDoc)).toBe('~~~``` still **code** After code.')
  })
})
