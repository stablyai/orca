import { expect, it } from 'vitest'
import { routeNativeChatHref } from './native-chat-href-routing'

it.each(['Dockerfile:2', 'makefile:2', 'GNUmakefile:2', 'Containerfile:7'])(
  'routes the known extensionless file location %s as a file, not a URL scheme',
  (href) => {
    expect(routeNativeChatHref(href)).toEqual({
      kind: 'file',
      pathText: href,
      line: null,
      column: null
    })
  }
)

it.each(['localhost:3000', 'localhost:3000#section', 'localhost:3000?a=1'])(
  'does not route a host and port (%s) as a file',
  (href) => {
    expect(routeNativeChatHref(href)).toEqual({ kind: 'none' })
  }
)

it('does not route a custom URL scheme with query or line fragment as a file', () => {
  expect(routeNativeChatHref('obsidian://open?vault=notes#L10')).toEqual({ kind: 'none' })
})

it.each([
  ['sandbox:/Users/me/My%20Docs/report.md', '/Users/me/My Docs/report.md', null],
  ['sandbox:/D:/work/report.png', 'D:/work/report.png', null],
  ['sandbox:/tmp/a.ts#L12', '/tmp/a.ts', 12]
])('routes the Codex file link %s to its host path', (href, pathText, line) => {
  expect(routeNativeChatHref(href)).toEqual({ kind: 'file', pathText, line, column: null })
})

it('does not route a sandbox: link without an absolute path as a file', () => {
  expect(routeNativeChatHref('sandbox://host/a.ts')).toEqual({ kind: 'none' })
})

it.each([
  ['src/a.ts#L12C5', 'src/a.ts', 12, 5],
  ['src/a.ts#L12C5-L14C2', 'src/a.ts', 12, 5],
  ['src/a.ts#L12C5?x=1', 'src/a.ts', 12, 5],
  ['src/a.ts#L12#L20C5', 'src/a.ts', 12, null],
  ['src/a.ts#L12C0', 'src/a.ts', 12, null],
  ['file:///tmp/a.ts#L12C5', '/tmp/a.ts', 12, 5],
  ['src/a.ts:10#L20C5', 'src/a.ts', 20, 5],
  ['src/a.ts:10:3#L20', 'src/a.ts', 20, null],
  ['file:///tmp/a.ts:10#L20C5', '/tmp/a.ts', 20, 5],
  ['README.md:10#L20C5', 'README.md', 20, 5],
  ['Dockerfile:2#L5', 'Dockerfile', 5, null]
])('keeps the line and column of fragment %s', (href, pathText, line, column) => {
  expect(routeNativeChatHref(href)).toEqual({ kind: 'file', pathText, line, column })
})

it.each([
  ['README.md:5#section', 'README.md:5'],
  ['Dockerfile:2?plain=1', 'Dockerfile:2']
])('routes root-level file location %s with query or non-line fragment', (href, pathText) => {
  expect(routeNativeChatHref(href)).toEqual({
    kind: 'file',
    pathText,
    line: null,
    column: null
  })
})

it.each([
  ['docs/100%%20done.md', 'docs/100% done.md', null],
  ['reports/Q4%20-%2050%.png', 'reports/Q4 - 50%.png', null],
  ['/Users/me/My%20Docs/100%.md#L12', '/Users/me/My Docs/100%.md', 12],
  ['C:/Users/me/My%20Docs/100%.md', 'C:/Users/me/My Docs/100%.md', null],
  ['docs/100%25%20done.md', 'docs/100% done.md', null]
])('decodes percent-escapes in %s alongside a bare %', (href, pathText, line) => {
  expect(routeNativeChatHref(href)).toEqual({ kind: 'file', pathText, line, column: null })
})

it('falls back to the raw path when a percent-escape is invalid UTF-8', () => {
  expect(routeNativeChatHref('docs/%E0%A4%A.md')).toEqual({
    kind: 'file',
    pathText: 'docs/%E0%A4%A.md',
    line: null,
    column: null
  })
})
