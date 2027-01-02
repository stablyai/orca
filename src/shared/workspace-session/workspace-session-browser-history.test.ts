import { describe, expect, it } from 'vitest'
import {
  normalizeBrowserHistoryEntries,
  normalizeBrowserHistoryUrl
} from './workspace-session-browser-history'

describe('normalizeBrowserHistoryUrl', () => {
  it('gives bare query and fragment markers the page’s own key', () => {
    expect(normalizeBrowserHistoryUrl('https://example.com/page')).toBe('https://example.com/page')
    expect(normalizeBrowserHistoryUrl('https://example.com/page?')).toBe('https://example.com/page')
    expect(normalizeBrowserHistoryUrl('https://example.com/page#')).toBe('https://example.com/page')
    expect(normalizeBrowserHistoryUrl('https://example.com/page?#')).toBe(
      'https://example.com/page'
    )
    expect(normalizeBrowserHistoryUrl('https://example.com/?')).toBe('https://example.com')
    expect(normalizeBrowserHistoryUrl('https://example.com/#')).toBe('https://example.com')
  })

  it('drops a bare query marker ahead of a fragment', () => {
    expect(normalizeBrowserHistoryUrl('https://example.com/page?#frag')).toBe(
      normalizeBrowserHistoryUrl('https://example.com/page#frag')
    )
  })

  it('keeps values: real queries, fragments and their trailing slashes stay distinct', () => {
    expect(normalizeBrowserHistoryUrl('https://example.com/page?q=a/')).toBe(
      'https://example.com/page?q=a/'
    )
    expect(normalizeBrowserHistoryUrl('https://example.com/page#top/')).toBe(
      'https://example.com/page#top/'
    )
    expect(normalizeBrowserHistoryUrl('https://example.com/page/?q=1')).toBe(
      'https://example.com/page/?q=1'
    )
  })
})

describe('normalizeBrowserHistoryEntries', () => {
  it('keeps one row for a page revisited under a bare marker spelling', () => {
    const visit = (url: string, lastVisitedAt: number) => ({
      url,
      normalizedUrl: url,
      title: 'Example',
      lastVisitedAt,
      visitCount: 1
    })
    const entries = normalizeBrowserHistoryEntries([
      visit('https://example.com/page', 2),
      visit('https://example.com/page#', 1)
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0]?.url).toBe('https://example.com/page')
  })
})
