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

it('does not route a host and port as a file', () => {
  expect(routeNativeChatHref('localhost:3000')).toEqual({ kind: 'none' })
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
  ['file:///tmp/a.ts:10#L20C5', '/tmp/a.ts', 20, 5]
])('keeps the line and column of fragment %s', (href, pathText, line, column) => {
  expect(routeNativeChatHref(href)).toEqual({ kind: 'file', pathText, line, column })
})
