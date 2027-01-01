import { expect, it } from 'vitest'
import { splitGeneratedCommitMessage } from './commit-message-generation'

it.each([
  ['Fix login redirect.', 'Fix login redirect'],
  ['Fix login redirect...', 'Fix login redirect'],
  // Why: trailing dots in a path or wildcard argument are content, not sentence punctuation.
  ['Run go test ./...', 'Run go test ./...'],
  ['Watch files under src/.', 'Watch files under src/.'],
  ['Resolve paths relative to ..', 'Resolve paths relative to ..']
])('keeps the subject %j as %j', (message, subject) => {
  expect(splitGeneratedCommitMessage(message).subject).toBe(subject)
})
