import { describe, expect, it } from 'vitest'
import { routeNativeChatHref } from './native-chat-href-routing'

describe('routeNativeChatHref', () => {
  it.each([
    [
      'file:///Users/dev/C#/App.cs',
      { kind: 'file', pathText: '/Users/dev/C#/App.cs', line: null, column: null }
    ],
    [
      'file:///Users/dev/C#/App.cs#L10C4',
      { kind: 'file', pathText: '/Users/dev/C#/App.cs', line: 10, column: 4 }
    ],
    [
      'sandbox:/Users/dev/C#/App.cs#L12',
      { kind: 'file', pathText: '/Users/dev/C#/App.cs', line: 12, column: null }
    ],
    [
      'file:///C:/repo/C#/App.cs#L42',
      { kind: 'file', pathText: 'C:/repo/C#/App.cs', line: 42, column: null }
    ],
    [
      'file:///Users/dev/notes/draft#1.md#L5',
      { kind: 'file', pathText: '/Users/dev/notes/draft#1.md', line: 5, column: null }
    ],
    [
      'file:///Users/dev/C#/shot.png',
      { kind: 'file', pathText: '/Users/dev/C#/shot.png', line: null, column: null }
    ],
    [
      'file:///Users/dev/C#/Makefile#L3',
      { kind: 'file', pathText: '/Users/dev/C#/Makefile', line: 3, column: null }
    ]
  ])('preserves literal # in file and sandbox URLs: %s', (href, expected) => {
    expect(routeNativeChatHref(href)).toEqual(expected)
  })

  it.each([
    [
      'file:///Users/dev/C%23/App.cs#L10',
      { kind: 'file', pathText: '/Users/dev/C#/App.cs', line: 10, column: null }
    ],
    [
      'file:///Users/dev/repo/App.cs#L10',
      { kind: 'file', pathText: '/Users/dev/repo/App.cs', line: 10, column: null }
    ],
    [
      'file:///Users/dev/repo/App.cs#section',
      { kind: 'file', pathText: '/Users/dev/repo/App.cs', line: null, column: null }
    ],
    [
      '/Users/dev/C#/App.cs#L10C4',
      { kind: 'file', pathText: '/Users/dev/C#/App.cs', line: 10, column: 4 }
    ]
  ])('keeps standard file URLs and plain paths working: %s', (href, expected) => {
    expect(routeNativeChatHref(href)).toEqual(expected)
  })
})
