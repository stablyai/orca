import { describe, expect, it } from 'vitest'
import { createStructuredAgentSessionOptionState } from '../options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../options/view/structured-agent-session-option-snapshot'
import { shouldDispatchStructuredPickerCommand } from './structured-picker-command-dispatch'

describe('shouldDispatchStructuredPickerCommand (#78695)', () => {
  const interactionSnapshot = structuredAgentSessionOptionSnapshot({
    ...createStructuredAgentSessionOptionState('antigravity', null),
    interactionModeSupported: true
  })

  it('dispatches argument-free agent commands on the first Enter', () => {
    for (const agent of ['claude', 'codex', 'antigravity'] as const) {
      for (const argumentHint of [undefined, '', '   ']) {
        expect(
          shouldDispatchStructuredPickerCommand({
            commandName: 'init',
            argumentHint,
            hostSetsGoals: false,
            agent,
            snapshot: [],
            ownership: {
              conversationCommands: ['clear'],
              sessionCommands: [{ name: 'init', kind: 'command', description: 'Init' }]
            }
          })
        ).toBe(true)
      }
    }
  })

  it('completes agent commands that declare an argument hint', () => {
    for (const agent of ['claude', 'grok', 'antigravity'] as const) {
      expect(
        shouldDispatchStructuredPickerCommand({
          commandName: 'deep-research',
          argumentHint: '<query>',
          hostSetsGoals: false,
          agent,
          snapshot: [],
          ownership: {
            conversationCommands: ['clear'],
            sessionCommands: [{ name: 'deep-research', kind: 'command', argumentHint: '<query>' }]
          }
        })
      ).toBe(false)
    }
  })

  it('completes Antigravity prompt built-ins lacking hints without blocking other agents', () => {
    for (const commandName of ['swarm', 'teamwork', 'grill-me', 'boost']) {
      expect(
        shouldDispatchStructuredPickerCommand({
          commandName,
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
      expect(
        shouldDispatchStructuredPickerCommand({
          commandName,
          hostSetsGoals: false,
          agent: 'claude',
          snapshot: [],
          ownership: {
            conversationCommands: ['clear'],
            sessionCommands: [{ name: commandName, kind: 'command', description: 'Custom' }]
          }
        })
      ).toBe(true)
    }
  })

  it('uses menuAgent for Antigravity prompt built-ins during a staged switch', () => {
    expect(
      shouldDispatchStructuredPickerCommand({
        commandName: 'swarm',
        hostSetsGoals: true,
        agent: 'antigravity',
        menuAgent: 'claude',
        snapshot: interactionSnapshot,
        opensMcpPanel: true,
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [{ name: 'swarm', kind: 'command', description: 'Custom' }]
        }
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        commandName: 'swarm',
        hostSetsGoals: true,
        agent: 'antigravity',
        menuAgent: 'antigravity',
        snapshot: interactionSnapshot,
        opensMcpPanel: true,
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [{ name: 'swarm', kind: 'command', description: 'Built-in' }]
        }
      })
    ).toBe(false)
    expect(
      shouldDispatchStructuredPickerCommand({
        commandName: 'swarm',
        hostSetsGoals: false,
        agent: 'claude',
        menuAgent: 'antigravity',
        snapshot: [],
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [{ name: 'swarm', kind: 'command', description: 'Built-in' }]
        }
      })
    ).toBe(false)
  })

  it('dispatches host actions even with optional hints and respects agent-owned compact hints', () => {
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
        shouldDispatchStructuredPickerCommand({
          ...base,
          commandName,
          argumentHint: commandName === 'compact' ? '[instructions]' : undefined
        })
      ).toBe(true)
    }
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'goal',
        hostSetsGoals: true
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'mcp',
        opensMcpPanel: true
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'compact',
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [{ name: 'compact', kind: 'command', description: 'Compact' }]
        }
      })
    ).toBe(true)
    expect(
      shouldDispatchStructuredPickerCommand({
        ...base,
        commandName: 'compact',
        argumentHint: '<instructions>',
        ownership: {
          conversationCommands: ['clear'],
          sessionCommands: [
            {
              name: 'compact',
              kind: 'command',
              description: 'Compact',
              argumentHint: '<instructions>'
            }
          ]
        }
      })
    ).toBe(false)
  })
})
