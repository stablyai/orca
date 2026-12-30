import { describe, expect, it } from 'vitest'
import { canToggleNativeChat } from './native-chat-availability'

describe('canToggleNativeChat custom terminal agent boundary', () => {
  it('refuses Chat toggle when a custom wrapper tab is detected as a built-in agent', () => {
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        customTerminalAgentId: 'custom-terminal:alpha',
        detectedAgent: 'claude',
        isChatViewMode: false,
        nativeChatTranscriptIsLocalReadable: true
      })
    ).toBe(false)
  })

  it('refuses Chat toggle even when the tab is already in chat view mode', () => {
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        customTerminalAgentId: 'custom-terminal:alpha',
        detectedAgent: 'claude',
        isChatViewMode: true,
        nativeChatTranscriptIsLocalReadable: true
      })
    ).toBe(false)
  })

  it('still allows Chat toggle for a normal terminal tab running a supported agent', () => {
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        customTerminalAgentId: undefined,
        detectedAgent: 'claude',
        isChatViewMode: false,
        nativeChatTranscriptIsLocalReadable: true
      })
    ).toBe(true)
  })

  it('refuses Chat toggle for a plain shell terminal without agent evidence', () => {
    expect(
      canToggleNativeChat({
        contentType: 'terminal',
        detectedAgent: null,
        launchAgent: null,
        resolvedAgent: null,
        isChatViewMode: false,
        nativeChatTranscriptIsLocalReadable: true
      })
    ).toBe(false)
  })
})
