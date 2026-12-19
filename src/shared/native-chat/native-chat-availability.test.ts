import { describe, expect, it } from 'vitest'
import { canToggleNativeChat, isNativeChatAgentAvailable } from './native-chat-availability'
import {
  isNativeChatSupportedAgent,
  nativeChatRequiresLocalTranscript
} from './native-chat-agent-support'

describe('Copilot terminal-backed native chat eligibility', () => {
  it('marks Copilot supported and local-transcript gated', () => {
    expect(isNativeChatSupportedAgent('copilot')).toBe(true)
    expect(nativeChatRequiresLocalTranscript('copilot')).toBe(true)
  })

  it('is available only when the local transcript is readable', () => {
    expect(isNativeChatAgentAvailable('copilot', true)).toBe(true)
    expect(isNativeChatAgentAvailable('copilot', false)).toBe(false)
  })

  it('toggles a live Copilot terminal only when locally readable', () => {
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        launchAgent: 'copilot',
        nativeChatTranscriptIsLocalReadable: true
      })
    ).toBe(true)
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        launchAgent: 'copilot',
        nativeChatTranscriptIsLocalReadable: false
      })
    ).toBe(false)
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        launchAgent: 'copilot'
      })
    ).toBe(false)
  })

  it('still allows returning from an open Copilot chat view to the terminal', () => {
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        launchAgent: 'copilot',
        nativeChatTranscriptIsLocalReadable: false,
        isChatViewMode: true
      })
    ).toBe(true)
  })

  it('does not make unsupported agents toggleable', () => {
    expect(isNativeChatSupportedAgent('gemini')).toBe(false)
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        launchAgent: 'gemini',
        nativeChatTranscriptIsLocalReadable: true
      })
    ).toBe(false)
  })
})
