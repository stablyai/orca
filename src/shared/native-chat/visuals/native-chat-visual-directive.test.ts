import { describe, expect, it } from 'vitest'
import {
  hasNativeChatVisualDirective,
  isNativeChatVisualFileName,
  withNativeChatVisualDirectiveTitles
} from './native-chat-visual-directive'

describe('native chat visual file names', () => {
  it('accepts Unicode letters and marks but not full-width separators or format chars', () => {
    expect(isNativeChatVisualFileName('行程地图.html')).toBe(true)
    expect(isNativeChatVisualFileName('नक्शा.html')).toBe(true)
    expect(isNativeChatVisualFileName('行程\uff0f地图.html')).toBe(false)
    expect(isNativeChatVisualFileName('行程\u202e地图.html')).toBe(false)
  })
})

describe('withNativeChatVisualDirectiveTitles', () => {
  it('replaces top-level visual directives with title or file while leaving fenced code untouched', () => {
    const input = [
      'Summary:',
      '::orca-visual{file="revenue.html" title="Q4 Revenue"}',
      '::orca-visual{file="latency.html"}',
      '```md',
      '::orca-visual{file="inside-fence.html" title="Should Stay Raw"}',
      '```',
      '~~~',
      '::orca-visual{file="tilde-fence.html"}',
      '~~~'
    ].join('\n')

    expect(withNativeChatVisualDirectiveTitles(input)).toBe(
      [
        'Summary:',
        'Q4 Revenue',
        'latency.html',
        '```md',
        '::orca-visual{file="inside-fence.html" title="Should Stay Raw"}',
        '```',
        '~~~',
        '::orca-visual{file="tilde-fence.html"}',
        '~~~'
      ].join('\n')
    )
  })

  it('detects directives only outside fenced code blocks', () => {
    expect(hasNativeChatVisualDirective('::orca-visual{file="chart.html"}')).toBe(true)
    expect(
      hasNativeChatVisualDirective('```\n::orca-visual{file="chart.html" title="Code"}\n```')
    ).toBe(false)
  })

  it('handles list-contained fences without hiding following directives', () => {
    const withClosedListFence = [
      '- ```',
      '  example',
      '  ::orca-visual{file="inside.html" title="Inside"}',
      '  ```',
      '',
      '::orca-visual{file="chart.html" title="1. Revenue"}'
    ].join('\n')

    expect(hasNativeChatVisualDirective(withClosedListFence)).toBe(true)
    expect(withNativeChatVisualDirectiveTitles(withClosedListFence)).toBe(
      [
        '- ```',
        '  example',
        '  ::orca-visual{file="inside.html" title="Inside"}',
        '  ```',
        '',
        '1. Revenue'
      ].join('\n')
    )

    const insideListFenceOnly = [
      '- ```',
      '  ::orca-visual{file="inside.html" title="Inside"}',
      '  ```'
    ].join('\n')
    expect(hasNativeChatVisualDirective(insideListFenceOnly)).toBe(false)

    const crlf = withClosedListFence.replace(/\n/g, '\r\n')
    expect(hasNativeChatVisualDirective(crlf)).toBe(true)
    expect(withNativeChatVisualDirectiveTitles(crlf)).toBe(
      [
        '- ```',
        '  example',
        '  ::orca-visual{file="inside.html" title="Inside"}',
        '  ```',
        '',
        '1. Revenue'
      ].join('\r\n')
    )

    const unclosedListFence = [
      '- ```',
      '  example',
      '',
      '::orca-visual{file="after.html" title="After"}'
    ].join('\n')
    expect(hasNativeChatVisualDirective(unclosedListFence)).toBe(true)
    expect(withNativeChatVisualDirectiveTitles(unclosedListFence)).toBe(
      ['- ```', '  example', '', 'After'].join('\n')
    )
  })
})
