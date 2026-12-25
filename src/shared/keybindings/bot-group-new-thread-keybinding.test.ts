import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition } from './definitions'
import { getEffectiveKeybindingsForAction } from './effective'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'

describe('botGroup.newThread keybinding invariants', () => {
  it('is registered under Bots with no default conflicts on macOS, Linux, or Windows', () => {
    expect(getKeybindingDefinition('botGroup.newThread')).toMatchObject({
      title: 'New thread in bot group room',
      group: 'Bots',
      scope: 'botGroup'
    })
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['botGroup.newThread'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })

  it('defaults to Cmd+Option+N on macOS and stays unbound on Windows/Linux', () => {
    expect(getEffectiveKeybindingsForAction('botGroup.newThread', 'darwin')).toEqual(['Mod+Alt+N'])
    expect(getEffectiveKeybindingsForAction('botGroup.newThread', 'linux')).toEqual([])
    expect(getEffectiveKeybindingsForAction('botGroup.newThread', 'win32')).toEqual([])
  })

  it('yields the macOS default to an explicit saved override for that chord', () => {
    expect(
      getEffectiveKeybindingsForAction('botGroup.newThread', 'darwin', {
        'tab.newTerminal': ['Mod+Alt+N']
      })
    ).toEqual([])
    expect(
      getEffectiveKeybindingsForAction('botGroup.newThread', 'darwin', {
        'chat.find': ['Mod+Alt+N']
      })
    ).toEqual([])
  })

  it('detects a collision with a chat-scoped action such as Find in chat', () => {
    const chord = ['Mod+Alt+Shift+8']
    const conflicts = findKeybindingConflicts(
      'darwin',
      { 'chat.find': chord, 'botGroup.newThread': chord },
      { includeMainProcessInterception: true }
    )
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.actionIds).toEqual(
      expect.arrayContaining(['botGroup.newThread', 'chat.find'])
    )
  })

  it('matches the macOS default and honors user rebindings and unbinding on every platform', () => {
    expect(
      keybindingMatchesAction(
        'botGroup.newThread',
        { key: 'n', code: 'KeyN', metaKey: true, altKey: true },
        'darwin'
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'botGroup.newThread',
        { key: 'Dead', code: 'KeyN', metaKey: true, altKey: true },
        'darwin'
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'botGroup.newThread',
        { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true },
        'darwin'
      )
    ).toBe(false)
    expect(
      keybindingMatchesAction(
        'botGroup.newThread',
        { key: 'n', code: 'KeyN', metaKey: true, altKey: true },
        'darwin',
        { 'botGroup.newThread': [] }
      )
    ).toBe(false)

    for (const platform of ['linux', 'win32'] as const) {
      expect(
        keybindingMatchesAction(
          'botGroup.newThread',
          { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true },
          platform
        )
      ).toBe(false)
      expect(
        keybindingMatchesAction(
          'botGroup.newThread',
          { key: 'n', code: 'KeyN', ctrlKey: true },
          platform,
          { 'botGroup.newThread': ['Mod+N'] }
        )
      ).toBe(true)
    }
  })
})
