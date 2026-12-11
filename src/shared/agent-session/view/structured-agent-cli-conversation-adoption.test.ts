import { describe, expect, it } from 'vitest'
import {
  STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_QODER_RESUME_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_SURFACE_RUNTIME_CAPABILITIES
} from '../capabilities/structured-agent-session-surface-capabilities'
import {
  adoptsCliConversations,
  hostSupportsCliConversationResume
} from './structured-agent-cli-conversation-adoption'

const V1_4_287_CAPABILITIES = [STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY]

describe('hostSupportsCliConversationResume', () => {
  it('refuses Copilot on a v1.4.287 capability set while keeping Claude and Codex working', () => {
    expect(hostSupportsCliConversationResume('copilot', V1_4_287_CAPABILITIES)).toBe(false)
    expect(hostSupportsCliConversationResume('claude', V1_4_287_CAPABILITIES)).toBe(true)
    expect(hostSupportsCliConversationResume('codex', V1_4_287_CAPABILITIES)).toBe(true)
    expect(hostSupportsCliConversationResume('pi', V1_4_287_CAPABILITIES)).toBe(true)
  })

  it('admits Copilot once the host advertises copilot-resume alongside resume-history', () => {
    expect(
      hostSupportsCliConversationResume(
        'copilot',
        STRUCTURED_AGENT_SESSION_SURFACE_RUNTIME_CAPABILITIES
      )
    ).toBe(true)
    expect(
      hostSupportsCliConversationResume('copilot', [
        STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY
      ])
    ).toBe(false)
    expect(hostSupportsCliConversationResume('copilot', undefined)).toBe(false)
  })
})

describe('Qoder adoption', () => {
  it('registers qoder as an adopting row agent', () => {
    expect(adoptsCliConversations('qoder')).toBe(true)
  })

  it('refuses Qoder on hosts without qoder-resume while other agents stay available', () => {
    expect(hostSupportsCliConversationResume('qoder', V1_4_287_CAPABILITIES)).toBe(false)
    expect(
      hostSupportsCliConversationResume('qoder', [
        STRUCTURED_AGENT_SESSION_RESUME_HISTORY_RUNTIME_CAPABILITY,
        STRUCTURED_AGENT_SESSION_COPILOT_RESUME_RUNTIME_CAPABILITY
      ])
    ).toBe(false)
    expect(
      hostSupportsCliConversationResume('qoder', [
        STRUCTURED_AGENT_SESSION_QODER_RESUME_RUNTIME_CAPABILITY
      ])
    ).toBe(false)
    expect(
      hostSupportsCliConversationResume(
        'qoder',
        STRUCTURED_AGENT_SESSION_SURFACE_RUNTIME_CAPABILITIES
      )
    ).toBe(true)
    expect(hostSupportsCliConversationResume('claude', V1_4_287_CAPABILITIES)).toBe(true)
    expect(hostSupportsCliConversationResume('qoder', undefined)).toBe(false)
  })
})
