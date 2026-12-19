import { describe, expect, it } from 'vitest'
import {
  CHAT_AGENT_RESTART_WINDOW_MS,
  classifyChatAgentExit,
  isDeliberateChatAgentExit,
  nextChatAgentRestartDelay
} from './chat-agent-watchdog-policy'

describe('chat agent watchdog policy', () => {
  it('never restarts on its own after /exit or a Ctrl+C', () => {
    expect(isDeliberateChatAgentExit(classifyChatAgentExit(0))).toBe(true)
    expect(isDeliberateChatAgentExit(classifyChatAgentExit(130))).toBe(true)
    expect(isDeliberateChatAgentExit(classifyChatAgentExit(137))).toBe(false)
    expect(isDeliberateChatAgentExit(classifyChatAgentExit(null))).toBe(false)
  })

  it('allows at most three resumes in ten minutes, then frees them as they age out', () => {
    const now = 1_000_000
    expect(nextChatAgentRestartDelay([], now)).not.toBeNull()
    expect(nextChatAgentRestartDelay([now - 1, now - 2, now - 3], now)).toBeNull()
    const aged = now - CHAT_AGENT_RESTART_WINDOW_MS
    expect(nextChatAgentRestartDelay([aged, now - 2, now - 3], now)).not.toBeNull()
  })
})
