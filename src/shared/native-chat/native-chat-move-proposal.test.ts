import { expect, it } from 'vitest'
import { readChatMoveProposal } from './native-chat-move-proposal'

it('keeps a quoted proposal inert and preserves an exact workspace id in a leading proposal', () => {
  const line = String.raw`::orca-move{"session":"s1","workspace":"repo::C:\\Work Space\\项目"}`
  expect(readChatMoveProposal(`Example:\n${line}\nContinue here`)).toBeNull()
  expect(readChatMoveProposal(`${line}\r\nContinue here`)).toEqual({
    session: 's1',
    workspace: 'repo::C:\\Work Space\\项目',
    body: 'Continue here'
  })
})
