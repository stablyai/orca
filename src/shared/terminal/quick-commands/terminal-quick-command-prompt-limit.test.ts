import { describe, expect, it } from 'vitest'
import type { TerminalQuickCommand } from './terminal-quick-command-types'
import { assertTerminalQuickCommandsStorable } from './terminal-quick-command-prompt-limit'

describe('assertTerminalQuickCommandsStorable', () => {
  it('reports a prompt just under 1 MiB as 1.0 MB, not 1,024 KB', () => {
    const command: TerminalQuickCommand = {
      id: 'long',
      label: 'Long',
      action: 'agent-prompt',
      agent: 'claude',
      prompt: 'a'.repeat(1024 * 1024 - 100),
      scope: { type: 'global' }
    }
    expect(() => assertTerminalQuickCommandsStorable([command])).toThrow(
      'The prompt for "Long" is 1.0 MB. Quick command prompts can be up to 256 KB.'
    )
  })
})
