import { describe, expect, it } from 'vitest'
import { buildHardWrappedHttpLogicalLineCandidates } from './hard-wrapped-terminal-http-links'
import { extractTerminalHttpLinks } from './terminal-http-url-extraction'
import type { TerminalLinkBufferLine } from './terminal-link-buffer'

function makeBufferLine(text: string): TerminalLinkBufferLine {
  const columns = Array.from({ length: text.length + 1 }, (_, index) => index)
  return {
    isWrapped: false,
    length: text.length,
    translateToString: (
      _trimRight?: boolean,
      startColumn = 0,
      endColumn = text.length,
      outColumns?: number[]
    ) => {
      outColumns?.push(...columns)
      return text.slice(startColumn, endColumn)
    }
  }
}

describe('hard-wrapped terminal HTTP links', () => {
  it('links a framed URL with parentheses across its wrapped rows', () => {
    const url = 'https://en.wikipedia.org/wiki/Rust_(programming_language)'
    const width = 20
    const rowTexts = [url.slice(0, width), url.slice(width, width * 2), url.slice(width * 2)]
    const rows = rowTexts.map((text) => makeBufferLine(`│ ${text.padEnd(width, ' ')} │`))

    const [candidate] = buildHardWrappedHttpLogicalLineCandidates(
      { getLine: (y) => rows[y] },
      rows.length
    )

    expect(candidate?.text).toBe(url)
    expect(extractTerminalHttpLinks(candidate?.text ?? '').map((link) => link.url)).toEqual([url])
  })

  it('does not join a parenthesized note wrapped below a URL in the same table cell', () => {
    const rows = [
      '│ Docs  │ https://example.com/docs/guide │',
      '│       │ (beta)                         │'
    ].map(makeBufferLine)
    const buffer = { getLine: (y: number) => rows[y] }

    expect(buildHardWrappedHttpLogicalLineCandidates(buffer, 1)[0]?.text).toBe(
      'https://example.com/docs/guide'
    )
    expect(buildHardWrappedHttpLogicalLineCandidates(buffer, 2)).toEqual([])
  })

  it('keeps a `#!/` route whole and trims a trailing `!` when the URL wraps inside a box frame', () => {
    const url = 'http://localhost:4200/#!/projects/42/settings/a!b'
    const width = 20
    const rowTexts = [url.slice(0, width), url.slice(width, width * 2), `${url.slice(width * 2)}!`]
    const rows = rowTexts.map((text) => makeBufferLine(`│ ${text.padEnd(width, ' ')} │`))

    const [candidate] = buildHardWrappedHttpLogicalLineCandidates(
      { getLine: (y) => rows[y] },
      rows.length
    )

    expect(candidate?.rows).toHaveLength(3)
    expect(extractTerminalHttpLinks(candidate?.text ?? '').map((link) => link.url)).toEqual([url])
  })
})
