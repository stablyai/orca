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
