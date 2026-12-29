import { describe, expect, it } from 'vitest'
import { buildNativeChatPickerItems } from '../../native-chat/input/composer/native-chat-picker-items'
import { structuredSessionSlashCommands } from './structured-agent-session-slash-menu'

describe('DSH goal command discovery', () => {
  const skill = { kind: 'skill' as const, name: 'global-analysis' }

  it('puts the exact command first in an empty chat with a matching skill', () => {
    for (const reported of [undefined, [], [skill]]) {
      const commands = structuredSessionSlashCommands('dsh', undefined, reported)
      const items = buildNativeChatPickerItems(commands, [], 'goal', '/', [skill])
      expect(items[0]).toMatchObject({ kind: 'command', name: 'goal' })
    }
  })

  it('uses the live description once and scopes the cold menu to the selected harness', () => {
    const live = { name: 'goal', kind: 'command' as const, description: 'DSH goal service' }
    const commands = structuredSessionSlashCommands('dsh', undefined, [skill, live])
    expect(commands.filter((row) => row.name === 'goal')).toEqual([
      { name: 'goal', description: live.description }
    ])
    expect(
      structuredSessionSlashCommands('dsh', [], undefined, { menuAgent: 'zcode' })
    ).not.toContainEqual(expect.objectContaining({ name: 'goal' }))
  })
})
