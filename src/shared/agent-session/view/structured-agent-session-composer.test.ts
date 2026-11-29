import { describe, expect, it, vi } from 'vitest'
import {
  dispatchStructuredAgentSessionComposerCommand,
  isLoneStructuredAgentSessionConversationCommand,
  isStructuredAgentSessionComposerCommand,
  structuredAgentSessionCommandChangesConversation
} from './structured-agent-session-composer'
import type { StructuredAgentSessionComposerOptions } from './structured-agent-session-composer'

const CONVERSATION_COMMANDS = ['clear', 'compact'] as const

function controller(
  agent: string,
  runConversationCommand = vi.fn(async () => ({ accepted: true, error: null }))
): StructuredAgentSessionComposerOptions & {
  runConversationCommand: typeof runConversationCommand
} {
  return {
    agent,
    snapshot: [],
    invokeAction: async () => true,
    setOption: async () => true,
    conversationCommands: CONVERSATION_COMMANDS,
    runConversationCommand
  }
}

describe('/new reaches the host clear command', () => {
  it('dispatches /new as clear for codex and pi', async () => {
    for (const agent of ['codex', 'pi']) {
      const options = controller(agent)
      const outcome = await dispatchStructuredAgentSessionComposerCommand('/new', options)
      expect(outcome).toMatchObject({ handled: true, accepted: true })
      expect(options.runConversationCommand).toHaveBeenCalledWith('clear', undefined, undefined)
    }
  })

  it('classifies /new as a host command only for the harnesses without a slash parser', () => {
    expect(isStructuredAgentSessionComposerCommand('/new', 'pi', [])).toBe(true)
    expect(isStructuredAgentSessionComposerCommand('/new', 'codex', [])).toBe(true)
    // Claude, OpenCode and ACP agents read their own leading slash, so `/new` stays theirs.
    for (const agent of ['claude', 'openclaude', 'opencode', 'opencode2', 'grok', 'cursor']) {
      expect(isStructuredAgentSessionComposerCommand('/new', agent, [])).toBe(false)
    }
  })

  it('reports /new as changing the conversation where it is aliased', () => {
    expect(structuredAgentSessionCommandChangesConversation('/new', 'pi')).toBe(true)
    expect(structuredAgentSessionCommandChangesConversation('/new', 'claude')).toBe(false)
  })

  it('keeps a lone /new usable as composer-state clearing input', () => {
    expect(isLoneStructuredAgentSessionConversationCommand('/new')).toBe(true)
    expect(isLoneStructuredAgentSessionConversationCommand('/new later')).toBe(false)
  })

  it('refuses arguments on /new, as it already does on clear', async () => {
    const options = controller('pi')
    const outcome = await dispatchStructuredAgentSessionComposerCommand('/new later', options)
    expect(outcome).toMatchObject({ handled: true, accepted: false })
    expect(outcome.errorCode).toBe('commandTakesNoArguments')
    expect(options.runConversationCommand).not.toHaveBeenCalled()
  })

  it('refuses /new where the host does not offer clear', async () => {
    const options = { ...controller('pi'), conversationCommands: ['compact' as const] }
    const outcome = await dispatchStructuredAgentSessionComposerCommand('/new', options)
    expect(outcome).toMatchObject({ handled: true, accepted: false })
    expect(outcome.errorCode).toBe('commandUnsupportedByHost')
    expect(options.runConversationCommand).not.toHaveBeenCalled()
  })
})
