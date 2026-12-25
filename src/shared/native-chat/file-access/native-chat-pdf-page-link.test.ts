import { expect, it } from 'vitest'
import { createNativeChatFileHref, routeNativeChatHref } from './native-chat-href-routing'

const file = (pathText: string) => ({ kind: 'file', pathText, line: null, column: null })

it('separates a PDF page from hashes in the filename, also through chat rewriting', () => {
  const cited = { ...file('./한글 #draft.pdf'), page: 14 }
  expect(routeNativeChatHref('./한글%20%23draft.pdf#page=14')).toEqual(cited)
  expect(
    routeNativeChatHref(createNativeChatFileHref('./한글 #draft.pdf', 'location', 14))
  ).toEqual(cited)
  expect(routeNativeChatHref('./report.pdf%23page=14')).toEqual(file('./report.pdf#page=14'))
  expect(routeNativeChatHref(createNativeChatFileHref('./report #1.pdf&page=14'))).toEqual(
    file('./report #1.pdf&page=14')
  )
})

it('opens the file normally when the page is invalid or the file is not a PDF', () => {
  for (const page of ['0', '-1', '1.5', '9007199254740992', '']) {
    expect(routeNativeChatHref(`./report.pdf#page=${page}`)).toEqual(file('./report.pdf'))
    expect(routeNativeChatHref(`#orca-native-chat-file=.%2Freport.pdf&page=${page}`)).toEqual(
      file('./report.pdf')
    )
  }
  expect(routeNativeChatHref('#orca-native-chat-file=.%2Fsource.ts&page=2')).toEqual(
    file('./source.ts&page=2')
  )
})
