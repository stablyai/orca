import { describe, expect, it } from 'vitest'
import {
  createMarkdownFenceTracker,
  getMarkdownFenceRanges,
  isInsideMarkdownFenceRange
} from './markdown-fence-scanner'

describe('closing fence suffix', () => {
  it('closes a backtick fence followed by a tab', () => {
    const tracker = createMarkdownFenceTracker()
    expect(tracker.consume('```ts')).toBe(true)
    expect(tracker.consume('```\t')).toBe(true)
    expect(tracker.insideFence).toBe(false)
  })

  it('closes a tilde fence followed by a tab', () => {
    const tracker = createMarkdownFenceTracker()
    expect(tracker.consume('~~~')).toBe(true)
    expect(tracker.consume('~~~\t')).toBe(true)
    expect(tracker.insideFence).toBe(false)
  })

  it('keeps the prose after a tab-terminated closing fence out of the code block', () => {
    const content = '```ts\nconst x = 1\n```\t\nAfter the code block\n'
    const ranges = getMarkdownFenceRanges(content)
    expect(ranges).toEqual([[0, content.indexOf('After')]])
    expect(isInsideMarkdownFenceRange(content.indexOf('After'), ranges)).toBe(false)
  })

  it('still treats a fence line with text after the tab as code', () => {
    const tracker = createMarkdownFenceTracker()
    expect(tracker.consume('```')).toBe(true)
    expect(tracker.consume('```\tx')).toBe(false)
    expect(tracker.insideFence).toBe(true)
  })
})
