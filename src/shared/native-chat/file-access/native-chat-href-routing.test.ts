import { expect, it } from 'vitest'
import { createNativeChatFileHref, routeNativeChatHref } from './native-chat-href-routing'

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
  ['README.md:5#section', 'README.md:5', 'section'],
  ['notes/doc.notes.json#block%203', 'notes/doc.notes.json', 'block 3'],
  ['notes/doc.notes.json#block?v=2', 'notes/doc.notes.json', 'block?v=2'],
  ['file:///tmp/doc.docx#sec-2%2Fp-4', '/tmp/doc.docx', 'sec-2/p-4']
])('preserves non-line fragment %s as an editor locator', (href, pathText, fragment) => {
  expect(routeNativeChatHref(href)).toEqual({
    kind: 'file',
    pathText,
    line: null,
    column: null,
    fragment
  })
})

it('round-trips editor fragments and literal # filenames through wrapped native chat hrefs', () => {
  const wrapped = createNativeChatFileHref('notes/my#doc.notes.json', 'location', 'block 3/sub')
  expect(routeNativeChatHref(wrapped)).toEqual({
    kind: 'file',
    pathText: 'notes/my#doc.notes.json',
    line: null,
    column: null,
    fragment: 'block 3/sub'
  })
})

it('routes root-level file location with query and no fragment', () => {
  expect(routeNativeChatHref('Dockerfile:2?plain=1')).toEqual({
    kind: 'file',
    pathText: 'Dockerfile:2',
    line: null,
    column: null
  })
})

it.each([
  `notes/doc.json#${'a'.repeat(1025)}`,
  'notes/doc.json#bad%00id',
  'notes/doc.json#bad%0Aid'
])('drops invalid or oversized fragment from %s', (href) => {
  const route = routeNativeChatHref(href)
  expect(route.kind).toBe('file')
  if (route.kind === 'file') {
    expect(route.fragment).toBeUndefined()
  }
})
