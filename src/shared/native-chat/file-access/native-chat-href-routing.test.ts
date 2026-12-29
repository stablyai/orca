import { expect, it } from 'vitest'
import { routeNativeChatHref } from './native-chat-href-routing'

it.each([
  ['file:///Users/dev/C#/App.cs#L10C4', '/Users/dev/C#/App.cs', 10, 4],
  ['sandbox:/Users/dev/C#/App.cs#L12', '/Users/dev/C#/App.cs', 12, null],
  ['file:///C:/repo/C#/App.cs#L42', 'C:/repo/C#/App.cs', 42, null],
  ['file:///Users/dev/C%23/notes.md#v1.2-notes', '/Users/dev/C#/notes.md', null, null]
])('keeps a literal # in the path of %s', (href, pathText, line, column) => {
  expect(routeNativeChatHref(href)).toEqual({ kind: 'file', pathText, line, column })
})
