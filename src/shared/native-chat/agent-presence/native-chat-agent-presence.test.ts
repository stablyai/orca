import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_AGENT_PRESENT,
  isNativeChatRestartNewConversation,
  nativeChatAgentExitWording,
  nextNativeChatAgentPresence
} from './native-chat-agent-presence'

describe('nextNativeChatAgentPresence', () => {
  it('latches an exit through unknown evidence and reports one restart when an agent returns', () => {
    const exited = nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, {
      agentGone: true,
      agentRunning: false,
      exitCode: 137,
      sessionId: 'a',
      now: 10
    })
    expect(exited).toEqual({ exit: { at: 10, exitCode: 137, sessionId: 'a' }, restartFrom: null })
    // A shell command between exit and relaunch proves nothing either way.
    const unknown = { agentGone: false, agentRunning: false, sessionId: 'a', now: 20 }
    expect(nextNativeChatAgentPresence(exited, unknown)).toBe(exited)
    const restarted = nextNativeChatAgentPresence(exited, { ...unknown, agentRunning: true })
    expect(restarted).toEqual({ exit: null, restartFrom: { sessionId: 'a' } })
    expect(isNativeChatRestartNewConversation(restarted.restartFrom, 'b')).toBe(true)
    expect(isNativeChatRestartNewConversation(restarted.restartFrom, 'a')).toBe(false)
  })

  it('keeps a live agent running while the shell-foreground report that its restart outran stays up', () => {
    const gone = { agentGone: true, agentRunning: false, sessionId: 'a', now: 10 }
    const exited = nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, gone)
    const restarted = nextNativeChatAgentPresence(exited, { ...gone, agentRunning: true, now: 20 })
    expect(restarted.exit).toBeNull()
    expect(nextNativeChatAgentPresence(restarted, { ...gone, now: 30 })).toBe(restarted)
    // Another exit code is another return to the shell, even with no report in between.
    expect(nextNativeChatAgentPresence(restarted, { ...gone, exitCode: 1, now: 35 }).exit?.at).toBe(
      35
    )
    // The same code from a later 133;D report is another return to the shell too.
    const counted = nextNativeChatAgentPresence(exited, {
      ...gone,
      agentRunning: true,
      shellReturn: 1,
      now: 20
    })
    expect(nextNativeChatAgentPresence(counted, { ...gone, shellReturn: 1, now: 30 })).toBe(counted)
    expect(
      nextNativeChatAgentPresence(counted, { ...gone, shellReturn: 2, now: 35 }).exit?.at
    ).toBe(35)
    const shellLeft = nextNativeChatAgentPresence(restarted, { ...gone, agentGone: false, now: 40 })
    expect(nextNativeChatAgentPresence(shellLeft, { ...gone, now: 50 }).exit?.at).toBe(50)
  })

  it('does not report a suspended agent as exited on Linux or macOS', () => {
    // Ctrl+Z: 128 + SIGTSTP is 148 on Linux and 146 on macOS; a resume would run the live session twice.
    for (const exitCode of [148, 146]) {
      const suspended = { agentGone: true, agentRunning: false, exitCode, sessionId: 'a', now: 10 }
      expect(nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, suspended).exit).toBeNull()
    }
  })

  it('keeps a suspended agent unexited through a later command and an early code-less shell return', () => {
    const early = nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, {
      agentGone: true,
      agentRunning: false,
      sessionId: 'a',
      now: 10
    })
    const suspended = { agentGone: true, agentRunning: false, suspended: true, sessionId: 'a' }
    expect(
      nextNativeChatAgentPresence(early, { ...suspended, exitCode: 148, now: 20 }).exit
    ).toBeNull()
    // `ls` after Ctrl+Z returns 0; the agent still waits for fg.
    expect(
      nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, { ...suspended, exitCode: 0, now: 30 })
        .exit
    ).toBeNull()
    // A code-less return with no session then a suspension: nothing came back, so no restart is reported.
    const unnamed = nextNativeChatAgentPresence(
      { ...early, exit: { at: 10, exitCode: null, sessionId: null } },
      { ...suspended, sessionId: null, exitCode: 148, now: 20 }
    )
    expect(unnamed).toEqual({ exit: null, restartFrom: null })
  })

  it('keeps the exited session as the previous one when a successor is suspended before it is seen running', () => {
    const exited = nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, {
      agentGone: true,
      agentRunning: false,
      exitCode: 137,
      sessionId: 'a',
      now: 10
    })
    const suspended = nextNativeChatAgentPresence(exited, {
      agentGone: true,
      agentRunning: false,
      suspended: true,
      exitCode: 148,
      sessionId: 'b',
      now: 20
    })
    expect(suspended.exit).toBeNull()
    expect(suspended.restartFrom).toEqual({ sessionId: 'a' })
  })

  it('offers the newer session when the host names another exit than the one shown', () => {
    const gone = { agentGone: true, agentRunning: false, hostNamedExit: true, exitCode: 1 }
    const exitedA = nextNativeChatAgentPresence(NATIVE_CHAT_AGENT_PRESENT, {
      ...gone,
      sessionId: 'a',
      now: 10
    })
    const again = nextNativeChatAgentPresence(exitedA, { ...gone, sessionId: 'a', now: 20 })
    expect(again).toBe(exitedA)
    const exitedB = nextNativeChatAgentPresence(exitedA, { ...gone, sessionId: 'b', now: 30 })
    expect(exitedB.exit).toEqual({ at: 30, exitCode: 1, sessionId: 'b' })
  })

  it('names SIGKILL as a kill and other signal deaths by signal', () => {
    expect(nativeChatAgentExitWording(137)).toEqual({ kind: 'killed', code: 137 })
    expect(nativeChatAgentExitWording(143)).toEqual({
      kind: 'signal',
      code: 143,
      signal: 'SIGTERM'
    })
    expect(nativeChatAgentExitWording(1)).toEqual({ kind: 'code', code: 1 })
  })
})
