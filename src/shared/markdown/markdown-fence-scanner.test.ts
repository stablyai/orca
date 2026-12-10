import { describe, expect, it } from 'vitest'
import { getMarkdownFenceRanges, hasClosingFenceSuffix } from './markdown-fence-scanner'

describe('markdown-fence-scanner closing fence rules', () => {
  it('closes a fenced code block when the closing fence has trailing tabs or spaces', () => {
    const markdown = '```ts\nconst x = 1\n```\t \nAfter fence\n'
    const ranges = getMarkdownFenceRanges(markdown)
    expect(ranges).toEqual([[0, markdown.indexOf('After fence')]])
  })

  it('does not close a fenced code block on mixed backtick and tilde characters', () => {
    const backtickBlock = '```\n```~~~\nstill code\n```\noutside\n'
    expect(getMarkdownFenceRanges(backtickBlock)).toEqual([[0, backtickBlock.indexOf('outside')]])

    const tildeBlock = '~~~\n~~~```\nstill code\n~~~\noutside\n'
    expect(getMarkdownFenceRanges(tildeBlock)).toEqual([[0, tildeBlock.indexOf('outside')]])
  })

  it('accepts only spaces and tabs in hasClosingFenceSuffix', () => {
    expect(hasClosingFenceSuffix(' \t ', 0, 3)).toBe(true)
    expect(hasClosingFenceSuffix('~~~', 0, 3)).toBe(false)
    expect(hasClosingFenceSuffix('```', 0, 3)).toBe(false)
    expect(hasClosingFenceSuffix(' ts', 0, 3)).toBe(false)
  })
})
