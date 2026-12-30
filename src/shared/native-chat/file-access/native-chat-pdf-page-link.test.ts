import { expect, it } from 'vitest'
import {
  createNativeChatFileHref,
  nativeChatLocationHref,
  routeNativeChatHref
} from './native-chat-href-routing'

const file = (pathText: string) => ({ kind: 'file', pathText, line: null, column: null })

it('separates a PDF page from hashes in the filename, also through chat rewriting', () => {
  const cited = { ...file('./한글 #draft.pdf'), anchor: 'page=14' }
  const route = routeNativeChatHref('./한글%20%23draft.pdf#page=14')
  expect(route).toEqual(cited)
  if (route.kind === 'file') {
    expect(routeNativeChatHref(nativeChatLocationHref(route))).toEqual(cited)
  }
  expect(routeNativeChatHref('./report.pdf%23page=14')).toEqual(file('./report.pdf#page=14'))
  for (const name of ['./report #1.pdf&page=14', './report.pdf#page=14', './a%23page=2.pdf']) {
    expect(routeNativeChatHref(createNativeChatFileHref(name))).toEqual(file(name))
  }
})

it('opens the file normally when the page is invalid or the file is not a PDF', () => {
  for (const page of ['0', '-1', '1.5', '9007199254740992', 'x', '']) {
    expect(routeNativeChatHref(`./report.pdf#page=${page}`)).toEqual(file('./report.pdf'))
    expect(routeNativeChatHref(`#orca-native-chat-file=.%2Freport.pdf#page%3D${page}`)).toEqual(
      file('./report.pdf')
    )
  }
  expect(routeNativeChatHref('#orca-native-chat-file=.%2Fsource.ts#page%3D2')).toEqual(
    file('./source.ts')
  )
})
