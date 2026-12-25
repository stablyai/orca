import { expect, it } from 'vitest'
import { classifyPluginGitAccessFailure } from './plugin-git-access-failure'

// Git prints this after every failed SSH connection, whatever the cause.
const SSH_TRAILER =
  '\r\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.'

const classify = (firstLine: string) =>
  classifyPluginGitAccessFailure({
    error: `${firstLine}${SSH_TRAILER}`,
    url: 'git@git.test:acme/notes.git',
    executionHost: 'this computer'
  })

it.each([
  'ssh: Could not resolve hostname git.test: nodename nor servname provided, or not known',
  'ssh: connect to host git.test port 22: Connection refused',
  'ssh: connect to host git.test port 22: Operation timed out'
])('is no access failure when SSH never connected: %s', (firstLine) => {
  expect(classify(firstLine)).toBeNull()
})

it.each(['git@git.test: Permission denied (publickey).', 'Host key verification failed.'])(
  'stays an access failure: %s',
  (firstLine) => {
    expect(classify(firstLine)).toMatchObject({ transport: 'ssh', gitHost: 'git.test' })
  }
)
