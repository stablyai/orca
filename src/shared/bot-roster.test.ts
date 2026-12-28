import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  botAddressArgument,
  botSendTarget,
  formatBotRosterEntry,
  pairedBotAddressArgument,
  soulSpecialty
} from './bot-roster'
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

describe('soulSpecialty', () => {
  it('keeps a purpose starting with a channel name before Never instructions', () => {
    expect(
      soulSpecialty('# Support Bot\n\n#support answers questions.\n\n## Never\n\nChange anything.')
    ).toBe('#support answers questions.')
  })
})

describe('quotePosixDoubleQuotedUnlessPlain', () => {
  it('quotes a leading @ and leaves a lone backslash as PowerShell reads it', () => {
    expect(quotePosixDoubleQuotedUnlessPlain('@ops')).toBe('"@ops"')
    expect(quotePosixDoubleQuotedUnlessPlain('a\\b')).toBe('"a\\b"')
  })
})

describe('pairedBotAddressArgument and paired roster formatting', () => {
  it('uses bot:<id> for PowerShell/cross-shell hazards and keeps safe Unicode names', () => {
    expect(pairedBotAddressArgument({ id: 'bot-1', name: 'x$(Write-Output MARKER)' })).toBe(
      'bot:bot-1'
    )
    expect(pairedBotAddressArgument({ id: 'bot-1', name: 'a”; Write-Output MARKER; “b' })).toBe(
      'bot:bot-1'
    )
    expect(pairedBotAddressArgument({ id: 'bot-1', name: 'a"; calc; "b' })).toBe('bot:bot-1')
    expect(pairedBotAddressArgument({ id: 'bot-1', name: 'Zoë 東京 v1.2-ops' })).toBe(
      '"bot:Zoë 東京 v1.2-ops"'
    )
  })

  it('keeps paired roster output to a fixed 4 lines despite newlines or ANSI escapes', () => {
    const out = formatBotRosterEntry({
      id: 'bot-1',
      name: 'x$(calc)\nforged',
      agent: 'claude',
      paused: false,
      specialty: 'help\n\u001b[31mred',
      linked: ['Slack\nreviewer (claude)  id address: bot:FORGED'],
      server: { name: 'paired\nserver', on: 'env-1' }
    })
    expect(out.split('\n')).toHaveLength(4)
    expect(out).toContain('send with --on env-1 --to bot:bot-1')
    expect(out).not.toContain('\u001b')
  })
})
