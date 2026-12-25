import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { stageStartupCommand } from './startup-command-staging'
import { multilineStartupCommandForHost } from './startup-command-submission'

const SCRIPT = '(\r\n  if true; then\r\n    echo "a b" \\\r\n      c\r\n  fi\r\n)'
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'multiline-startup-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function deliver(
  command: string,
  shellPath: string,
  options: { bracketedPasteSafe: boolean; directory?: string } = { bracketedPasteSafe: true }
) {
  return stageStartupCommand({
    command: multilineStartupCommandForHost(command, 'linux'),
    shellPath,
    startupCommandDelivery: 'shell-ready',
    platform: 'linux',
    directory,
    ...options
  })
}

it('hands a POSIX shell the saved lines as one script', () => {
  const { command, scriptPath } = deliver(SCRIPT, '/bin/zsh')

  expect(command).not.toContain('\n')
  expect(readFileSync(scriptPath ?? '', 'utf8')).toContain(
    '\n(\n  if true; then\n    echo "a b" \\\n      c\n  fi\n)\n'
  )
})

it('records the command in shell history as the same text it runs', () => {
  const { scriptPath } = deliver("echo 'a'\necho b\\", '/bin/zsh')

  expect(readFileSync(scriptPath ?? '', 'utf8')).toContain(
    `\ntest -n "$ZSH_VERSION" && eval 'builtin print -rs -- '"'"'echo '"'"'"'"'"'"'"'"'a'"'"'"'"'"'"'"'"'\necho b'"'"'"'"\\\\""\\\\"'"'\necho 'a'\necho b\\\n`
  )
})

it('keeps a command that starts with a space out of history as the shell would', () => {
  const command = ' export TOKEN=s3cret\necho b'
  const script = (shellPath: string) =>
    readFileSync(deliver(command, shellPath).scriptPath ?? '', 'utf8')

  expect(script('/bin/zsh')).toContain(
    `\ntest -n "$ZSH_VERSION" && eval '[[ -o hist_ignore_space ]] || builtin print -rs -- '"'"' export TOKEN=s3cret\necho b'"'"\n export TOKEN=s3cret\necho b\n`
  )
  expect(script('/usr/bin/fish')).not.toContain('history')
})

// A typed line break would let the first command read the later lines as its input.
it('never types a line break into a shell that cannot take the lines as one unit', () => {
  expect(deliver('npm install\nnpm test', '/bin/tcsh', { bracketedPasteSafe: false }).command).toBe(
    'npm install; npm test'
  )
  expect(multilineStartupCommandForHost('npm install\r\nnpm test', 'win32')).toBe(
    'npm install; npm test'
  )
  expect(multilineStartupCommandForHost('npm install\nnpm test', undefined)).toBe(
    'npm install; npm test'
  )
})

it('joins lines after a failed script write only when the shell takes no paste', () => {
  const missing = join(directory, 'missing')
  const command = 'if true; then\necho OK\nfi'

  expect(
    deliver(command, '/bin/bash', { bracketedPasteSafe: true, directory: missing })
  ).toMatchObject({ command, delivery: 'typed-after-stage-failed' })
  expect(
    deliver('npm install\nnpm test', '/bin/sh', { bracketedPasteSafe: false, directory: missing })
      .command
  ).toBe('npm install; npm test')
})
