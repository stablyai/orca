import { describe, expect, it } from 'vitest'
import type { TerminalQuickCommand } from '../../terminal/quick-commands/terminal-quick-command-types'
import {
  normalizeNativeChatPinnedPrompts,
  pinnedNativeChatPrompts,
  withNativeChatPromptPinned
} from './native-chat-pinned-prompts'

const pin = (commandId: string, hostId = 'local') => ({ hostId, commandId })
const prompt = (id: string, agent: 'claude' | 'codex' = 'claude'): TerminalQuickCommand => ({
  id,
  label: id,
  action: 'agent-prompt',
  agent,
  prompt: `/${id}`
})

describe('normalizeNativeChatPinnedPrompts', () => {
  it('keeps the pins it can read when a saved list holds damaged ones', () => {
    const saved = [null, 'log', { hostId: 'local' }, pin('', 'local'), pin('log'), pin('log')]
    expect(normalizeNativeChatPinnedPrompts(saved)).toEqual([pin('log')])
    expect(normalizeNativeChatPinnedPrompts({ log: true })).toEqual([])
  })
})

describe('withNativeChatPromptPinned', () => {
  it('keeps the order of the other pins, and pins a prompt once', () => {
    const pins = [pin('log'), pin('invoice')]
    expect(withNativeChatPromptPinned(pins, pin('log'), true)).toEqual(pins)
    expect(withNativeChatPromptPinned(pins, pin('timecard'), true)).toEqual([
      ...pins,
      pin('timecard')
    ])
    expect(withNativeChatPromptPinned(pins, pin('log', 'runtime:mac'), false)).toEqual(pins)
    expect(withNativeChatPromptPinned(pins, pin('log'), false)).toEqual([pin('invoice')])
  })
})

describe('pinnedNativeChatPrompts', () => {
  const ids = (pins: ReturnType<typeof pin>[], commands: TerminalQuickCommand[]) =>
    pinnedNativeChatPrompts(pins, [{ hostId: 'local', commands }], 'claude').map(({ id }) => id)

  it('follows the order of the pins, not of the saved commands', () => {
    expect(ids([pin('invoice'), pin('log')], [prompt('log'), prompt('invoice')])).toEqual([
      'invoice',
      'log'
    ])
  })

  it("never offers another agent's prompt, a terminal command, or another host's", () => {
    const shell: TerminalQuickCommand = {
      id: 'clean',
      label: 'clean',
      command: 'git clean -fd',
      appendEnter: true
    }
    const pins = [pin('review'), pin('clean'), pin('log', 'runtime:mac'), pin('deleted')]
    expect(ids(pins, [prompt('review', 'codex'), shell, prompt('log')])).toEqual([])
  })
})
