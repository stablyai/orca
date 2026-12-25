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
  'ssh: connect to host git.test port 22: Operation timed out',
  'kex_exchange_identification: read: Connection reset by peer\r\nConnection reset by 192.0.2.1 port 22',
  'kex_exchange_identification: Connection closed by remote host\r\nConnection closed by 192.0.2.1 port 22',
  'ssh_exchange_identification: Connection closed by remote host',
  'Connection timed out during banner exchange\r\nConnection to 192.0.2.1 port 22 timed out'
])('is no access failure when SSH never connected: %s', (firstLine) => {
  expect(classify(firstLine)).toBeNull()
})

it.each([
  'git@git.test: Permission denied (publickey).',
  'Host key verification failed.',
  // A refused jump host or ProxyCommand breaks the outer banner exchange too.
  'git@jump.test: Permission denied (publickey).\r\nkex_exchange_identification: Connection closed by remote host\r\nConnection closed by UNKNOWN port 65535',
  'Host key verification failed.\r\nkex_exchange_identification: Connection closed by remote host',
  'Received disconnect from 192.0.2.1 port 22:2: Too many authentication failures\r\nkex_exchange_identification: Connection closed by remote host'
])('stays an access failure: %s', (firstLine) => {
  expect(classify(firstLine)).toMatchObject({ transport: 'ssh', gitHost: 'git.test' })
})
