import { describe, expect, it } from 'vitest'
import { nativeChatPickerCommands } from '../../native-chat/input/commands/native-chat-skill-visibility'
import {
  buildNativeChatPickerItems,
  nativeChatPickerEnterDispatchesCommand
} from '../../native-chat/input/composer/native-chat-picker-items'
import { structuredSessionSlashCommands } from './structured-agent-session-slash-menu'

describe('Antigravity prompt-taking built-in slash commands', () => {
  const reported = [
    { name: 'swarm', description: 'Run a swarm of agents' },
    { name: 'teamwork', description: 'Invoke a team of agents' },
    { name: 'boost', description: 'Invoke the Boost orchestrator' },
    { name: 'browser', description: 'Invoke a browser agent' },
    { name: 'schedule', description: 'Run an instruction on a schedule' },
    { name: 'grill-me', description: 'Interview me to align on a plan' },
    { name: 'learn', description: 'Capture reusable skills' },
    { name: 'plan', description: 'Plan carefully before executing a task' },
    { name: 'agy-customizations', description: 'Antigravity customization guide' },
    { name: 'antigravity-guide', description: 'Antigravity docs guide' },
    { name: 'run-workflow', description: 'Run a dynamic workflow' },
    { name: 'compact', description: 'Compact the conversation now' },
    { name: 'usage', description: 'Show session token usage' },
    { name: 'init', description: 'Initialize project context' }
  ].map((entry) => ({ ...entry, kind: 'command' as const }))

  it('inserts task-taking built-ins into the composer while immediate commands still dispatch', () => {
    const commands = nativeChatPickerCommands(
      'antigravity',
      structuredSessionSlashCommands('antigravity', ['clear'], reported),
      []
    )
    const items = buildNativeChatPickerItems(commands, [], '', '/', undefined)
    const commandsByName = new Map(
      items.flatMap((item) => (item.kind === 'command' ? [[item.name, item] as const] : []))
    )
    for (const name of [
      'swarm',
      'teamwork',
      'boost',
      'browser',
      'schedule',
      'grill-me',
      'learn',
      'plan',
      'agy-customizations',
      'antigravity-guide',
      'run-workflow'
    ]) {
      const item = commandsByName.get(name)
      if (!item) {
        throw new Error(`missing ${name}`)
      }
      expect(item.insertOnPick).toBe(true)
      expect(nativeChatPickerEnterDispatchesCommand(item, true)).toBe(false)
    }
    for (const name of ['compact', 'usage', 'init']) {
      const item = commandsByName.get(name)
      if (!item) {
        throw new Error(`missing ${name}`)
      }
      expect(item.insertOnPick).toBeUndefined()
      expect(nativeChatPickerEnterDispatchesCommand(item, true)).toBe(true)
    }
  })
})
