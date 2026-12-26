import { describe, expect, it } from 'vitest'
import { createStructuredAgentSessionOptionState } from '../options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../options/view/structured-agent-session-option-snapshot'
import { shouldDispatchStructuredPickerCommand } from './structured-picker-command-dispatch'

describe('shouldDispatchStructuredPickerCommand (#78695)', () => {
  const interactionSnapshot = structuredAgentSessionOptionSnapshot({
    ...createStructuredAgentSessionOptionState('antigravity', null),
    interactionModeSupported: true
  })

  it('completes agent-reported slash commands instead of dispatching them bare', () => {
    for (const commandName of ['swarm', 'teamwork', 'grill-me', 'boost']) {
      expect(
        shouldDispatchStructuredPickerCommand({
          commandName,
          draftText: `/${commandName}`,
          hostSetsGoals: true,
          agent: 'antigravity',
          snapshot: interactionSnapshot,
          opensMcpPanel: true,
          ownership: {
            conversationCommands: ['clear'],
            sessionCommands: [{ name: commandName, kind: 'command', description: 'Built-in' }]
          }
        })
      ).toBe(false)
    }
  })

  it('dispatches bare host actions and completes agent-owned compact or drafts with trailing text', () => {
    const base = {
      hostSetsGoals: false,
      agent: 'antigravity' as const,
      snapshot: interactionSnapshot,
      opensMcpPanel: false,
      ownership: {
        conversationCommands: ['clear', 'compact'] as const,
        sessionCommands: [{ name: 'compact', kind: 'command' as const, description: 'Compact' }]
      }
    }
    for (const commandName of ['clear', 'new', 'model', 'effort', 'compact', 'plan']) {
      expect(
        shouldDispatchStructuredPickerCommand({ ...base, commandName, draftText: '/cl' })
      ).toBe(true)
      expect(
        shouldDispatchStructuredPickerCommand({ ...base, commandName, draftText: '/cl ' })
      ).toBe(true)
      expect(
        shouldDispatchStructuredPickerCommand({ ...base, commandName, draftText: '/cl fix bug' })
      ).toBe(false)
    }
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'goal',
        draftText: '/goal',
        hostSetsGoals: true
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'mcp',
        draftText: '/mcp',
        opensMcpPanel: true
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'compact',
        draftText: '/compact',
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [{ name: 'compact', kind: 'command', description: 'Compact' }]
        }
      })
    ).toBe(false)
  })
})
