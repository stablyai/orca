import { describe, expect, it } from 'vitest'
import { hiddenKeybindingActionIds } from './hidden-actions'

describe('hiddenKeybindingActionIds', () => {
  it.each([
    ['no settings yet', null, []],
    ['an existing profile with every agent on', { disabledTuiAgents: [] }, []],
    ['an unstamped record keeps the board', { workspaceBoardAvailable: undefined }, []],
    ['a disabled agent', { disabledTuiAgents: ['claude'] }, ['tab.newAgent.claude']],
    [
      'a new profile with two agents off',
      { disabledTuiAgents: ['codex', 'claude'], workspaceBoardAvailable: false },
      ['tab.newAgent.codex', 'tab.newAgent.claude', 'workspace.openBoard']
    ]
  ] as const)('lists the rows hidden for %s', (_case, settings, expected) => {
    expect(hiddenKeybindingActionIds(settings)).toEqual(expected)
  })
})
