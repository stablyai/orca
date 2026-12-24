import { expect, it } from 'vitest'
import { createNativeChatFileHref, routeNativeChatHref } from './native-chat-href-routing'

it('keeps PDF page fragments separate from encoded filename hashes through chat rewriting', () => {
  const target = routeNativeChatHref('./한글%20%23draft.pdf#page=14')
  expect(target).toEqual({
    kind: 'file',
    pathText: './한글 #draft.pdf',
    line: null,
    column: null,
    page: 14
  })
  if (target.kind !== 'file') {
    throw new Error('Expected file')
  }
  expect(
    routeNativeChatHref(createNativeChatFileHref(target.pathText, 'location', target.page))
  ).toEqual(target)
  expect(routeNativeChatHref('./report.pdf%23page=14')).toEqual({
    kind: 'file',
    pathText: './report.pdf#page=14',
    line: null,
    column: null
  })
  expect(routeNativeChatHref('./report.pdf#page=0')).toEqual({
    kind: 'file',
    pathText: './report.pdf',
    line: null,
    column: null
  })
  expect(routeNativeChatHref('./report.pdf#page=0014')).toEqual({
    kind: 'file',
    pathText: './report.pdf',
    line: null,
    column: null,
    page: 14
  })
  expect(routeNativeChatHref('./report.pdf#page=9007199254740992')).toEqual({
    kind: 'file',
    pathText: './report.pdf',
    line: null,
    column: null
  })
  expect(routeNativeChatHref('https://example.org/report.pdf#page=14')).toEqual({
    kind: 'web',
    url: 'https://example.org/report.pdf#page=14'
  })
  expect(routeNativeChatHref('./source.ts#L14C3')).toEqual({
    kind: 'file',
    pathText: './source.ts',
    line: 14,
    column: 3
  })
  const literalPath = './한글 #draft.pdf&page=14'
  expect(routeNativeChatHref(createNativeChatFileHref(literalPath, 'literal', 2))).toEqual({
    kind: 'file',
    pathText: literalPath,
    line: null,
    column: null,
    pathKind: 'literal'
  })
  expect(routeNativeChatHref(createNativeChatFileHref(literalPath))).toEqual({
    kind: 'file',
    pathText: literalPath,
    line: null,
    column: null
  })
  for (const page of ['0', '-1', '1.5', '9007199254740992', 'invalid', '']) {
    expect(routeNativeChatHref(`#orca-native-chat-file=.%2Freport.pdf&page=${page}`)).toEqual({
      kind: 'file',
      pathText: './report.pdf',
      line: null,
      column: null
    })
  }
  expect(routeNativeChatHref('#orca-native-chat-file=.%2Fsource.ts&page=2')).toEqual({
    kind: 'file',
    pathText: './source.ts&page=2',
    line: null,
    column: null
  })
})
