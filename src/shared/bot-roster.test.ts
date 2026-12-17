import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  botAddressArgument,
  botRosterFields,
  botSendTarget,
  formatBotRosterEntry,
  type BotRosterEntry
} from './bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from './shell/launch/shell-argument-quoting'

// Bot names keep spaces, quotes, backslashes and `$`; `New bot` is the default.
const names = ['New bot', 'Ops $HOME `echo X`', '@ops', 'a\\b', "it's"]

// The argv sh hands `orca` for a pasted command line.
function shArgv(commandLine: string): string[] {
  const out = spawnSync('/bin/sh', ['-c', `orca() { printf '%s\\n' "$@"; }; ${commandLine}`], {
    encoding: 'utf8'
  })
  return out.stdout.split('\n').slice(0, -1)
}

describe.skipIf(process.platform === 'win32')('bot names in pasted commands', () => {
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

describe('bot roster launch choices', () => {
  const entry = (launch?: BotRosterEntry['launch']): BotRosterEntry => ({
    id: 'bot-1',
    name: 'Ops',
    agent: 'claude',
    paused: false,
    specialty: null,
    linked: [],
    ...(launch !== undefined ? { launch } : {})
  })

  it.each([
    [
      'model and effort',
      { model: 'opencode-go/deepseek-v4.1-flash', options: { effort: 'high' } },
      '  Model: "opencode-go/deepseek-v4.1-flash" (effort "high")'
    ],
    [
      'model with default effort',
      { model: 'opencode-go/deepseek-v4.1-flash' },
      '  Model: "opencode-go/deepseek-v4.1-flash" (effort default)'
    ],
    [
      'effort with default model',
      { options: { effort: 'high' } },
      '  Model: default (effort "high")'
    ],
    ['confirmed default', null, '  Model: default'],
    ['undisclosed launch', undefined, '  Model: unknown']
  ])('shows %s', (_label, launch, line) => {
    const lines = formatBotRosterEntry(entry(launch)).split('\n')
    expect(lines).toContain(line)
    expect(lines.indexOf(line)).toBe(lines.findIndex((text) => text.startsWith('  For: ')) + 1)
    expect(lines.indexOf(line)).toBe(lines.findIndex((text) => text.startsWith('  Linked: ')) - 1)
  })

  it('keeps paired launch text quoted on one line', () => {
    const roster = formatBotRosterEntry(
      entry({
        model: 'evil\n  Linked: forged',
        options: { effort: 'high\u001b[31m' }
      })
    )
    expect(roster.split('\n')).toContain('  Model: "evil Linked: forged" (effort "high [31m")')
    expect(roster).not.toContain('\u001b')
    expect(roster.split('\n')).not.toContain('  Linked: forged')
  })

  it('carries the launch choice and confirms when none is saved', () => {
    const bot = {
      id: 'bot-1',
      name: 'Ops',
      agent: 'claude' as const,
      paused: false,
      slack: null,
      slackApps: [],
      linear: null,
      linearWorkspaces: [],
      github: null,
      discordServers: []
    }
    expect(
      botRosterFields({ ...bot, launch: { model: 'x/y', options: { effort: 'high' } } }).launch
    ).toEqual({ model: 'x/y', options: { effort: 'high' } })
    expect(botRosterFields(bot).launch).toBeNull()
  })
})

describe('quotePosixDoubleQuotedUnlessPlain', () => {
  it('quotes a leading @ and leaves a lone backslash as PowerShell reads it', () => {
    expect(quotePosixDoubleQuotedUnlessPlain('@ops')).toBe('"@ops"')
    expect(quotePosixDoubleQuotedUnlessPlain('a\\b')).toBe('"a\\b"')
  })
})
