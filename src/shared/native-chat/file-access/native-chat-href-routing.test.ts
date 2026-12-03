import { expect, it } from 'vitest'
import { routeNativeChatHref } from './native-chat-href-routing'

it('routes a known extensionless file location as a file, not a URL scheme', () => {
  expect(routeNativeChatHref('Dockerfile:2')).toEqual({
    kind: 'file',
    pathText: 'Dockerfile:2',
    line: null
  })
  expect(routeNativeChatHref('localhost:3000')).toEqual({ kind: 'none' })
})

it('keeps the line of a fragment that also names a column', () => {
  expect(routeNativeChatHref('src/a.ts#L12C5')).toEqual({
    kind: 'file',
    pathText: 'src/a.ts',
    line: 12
  })
  expect(routeNativeChatHref('src/a.ts#L12C5-L14C2')).toEqual({
    kind: 'file',
    pathText: 'src/a.ts',
    line: 12
  })
  expect(routeNativeChatHref('file:///tmp/a.ts#L12C5')).toEqual({
    kind: 'file',
    pathText: '/tmp/a.ts',
    line: 12
  })
})
