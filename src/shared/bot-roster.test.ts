import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { botAddressArgument, botSendTarget, formatBotRosterEntry } from './bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from './shell/launch/shell-argument-quoting'

// Bot names keep spaces, quotes, backslashes and `$`; `New bot` is the default.
const names = ['New bot', 'Ops $HOME `echo X`', '@ops', 'a\\b', "it's"]

// The argv sh hands `orca` for a pasted command line.
function shArgv(commandLine: string): string[] {
  const out = spawnSync('/bin/sh', ['-c', `orca() { printf '%s\\000' "$@"; }; ${commandLine}`], {
    encoding: 'utf8'
  })
  return out.stdout.split('\0').slice(0, -1)
}

describe.skipIf(process.platform === 'win32')('names in pasted commands', () => {
  it('keeps a backslash and line break in a paired server name', () => {
    const name = 'Kitchen\\\nDesk'
    expect(shArgv(`orca --on ${quotePosixDoubleQuotedUnlessPlain(name)}`)).toEqual(['--on', name])
  })

  it.each(names)('keeps %s one literal argument', (name) => {
    expect(shArgv(`orca --bot ${quotePosixDoubleQuotedUnlessPlain(name)}`)).toEqual(['--bot', name])
    expect(shArgv(`orca --to ${botAddressArgument(name)}`)).toEqual(['--to', `bot:${name}`])
    expect(shArgv(`orca ${botSendTarget('bot:x', { name, on: name })}`)).toEqual([
      '--on',
      name,
      '--to',
      'bot:x'
    ])

    const roster = formatBotRosterEntry({
      id: 'bot-1',
      name,
      agent: 'claude',
      paused: false,
      specialty: null,
      linked: [],
      chats: { count: 2, home: true }
    })
    const list = roster.slice(roster.indexOf('list them with: ') + 'list them with: '.length, -1)
    expect(shArgv(list)).toEqual(['bot', 'chats', '--bot', name])
  })
})

describe('quotePosixDoubleQuotedUnlessPlain', () => {
  it('quotes a leading @ and leaves a lone backslash as PowerShell reads it', () => {
    expect(quotePosixDoubleQuotedUnlessPlain('@ops')).toBe('"@ops"')
    expect(quotePosixDoubleQuotedUnlessPlain('a\\b')).toBe('"a\\b"')
  })
})

describe('formatBotRosterEntry chat summary', () => {
  const entry = {
    id: 'bot-1',
    name: 'Helper',
    agent: 'claude' as const,
    paused: false,
    specialty: null,
    linked: [],
    chats: { count: 1, home: true }
  }

  it('does not say Home plus 0 others when Home is the only chat', () => {
    expect(formatBotRosterEntry(entry)).toContain(
      '  Chats: 1 (Home; list them with: orca bot chats'
    )
  })

  it('keeps the other count when there are more chats', () => {
    expect(formatBotRosterEntry({ ...entry, chats: { count: 2, home: true } })).toContain(
      '  Chats: 2 (Home plus 1 other; list them with: orca bot chats'
    )
  })
})
