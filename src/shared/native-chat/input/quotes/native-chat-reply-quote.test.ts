import { expect, it } from 'vitest'
import { nativeChatReplyQuoteOf, withNativeChatReplyContext } from './native-chat-reply-quote'

it('round-trips whitespace-only lines in a reply quote', () => {
  const excerpt = 'alpha\n   \nbeta'
  const text = withNativeChatReplyContext('Answer', { author: 'user', excerpt }, '')
  expect(nativeChatReplyQuoteOf(text)).toMatchObject({ excerpt, rest: 'Answer' })
})
