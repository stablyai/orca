import { expect, it } from 'vitest'
import { botChatReferenceId } from './bot-chat-references'

it('reads the chat id `orca bot chats` prints from a chat link, and nothing else', () => {
  expect(botChatReferenceId('chat:7c9e6679-7425-40de-944b-e07fc1f90ae7')).toBe(
    '7c9e6679-7425-40de-944b-e07fc1f90ae7'
  )
  expect(botChatReferenceId('chat:bot-group-member-a1_b2')).toBe('bot-group-member-a1_b2')
  for (const target of [
    'chat:',
    'chat:-leading-dash',
    'chat:a/b',
    'chat:a b',
    'chat:../x',
    'chat:a?b=1',
    'chat://abc',
    'Chat:abc',
    'item:7',
    'https://example.com/chat:abc',
    `chat:${'a'.repeat(129)}`,
    null,
    undefined
  ]) {
    expect(botChatReferenceId(target)).toBeNull()
  }
})
