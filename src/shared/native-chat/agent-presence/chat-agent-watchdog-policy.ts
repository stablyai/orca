import { isSuspendedAgentExitCode } from './native-chat-agent-presence'
import type { SleepingAgentLaunchConfig } from '../../agent-session/lifecycle/agent-session-resume'

/** Why a chat's agent is no longer in front of its pane, as the host's watchdog recorded it. */
export type ChatAgentExitCause =
  /** Exit 0: the user ended it (/exit) or it finished. */
  | 'clean'
  /** SIGINT (130): a Ctrl+C the user typed. */
  | 'interrupted'
  /** SIGKILL (137); `oom` says whether the kernel reported an out-of-memory kill. */
  | 'killed'
  /** Any other non-zero code or fatal signal. */
  | 'crashed'
  /** The shell is back in front but reported no code (no shell integration, or Orca was down). */
  | 'gone'

export type ChatAgentWatchdogPhase =
  | 'running'
  /** Exited; nothing scheduled. The chat offers Resume / Restart with history / Start fresh / Close. */
  | 'exited'
  /** An automatic resume is scheduled or running. */
  | 'restarting'
  /** Automatic resumes hit the cap or failed; the chat offers the buttons. */
  | 'gave-up'

export type ChatAgentWatchdogState = {
  phase: ChatAgentWatchdogPhase
  agent: string
  sessionId: string | null
  /** The session's history file, for a restart that seeds a new session from it. */
  transcriptPath?: string
  /** Only set once the agent has left. */
  exit?: {
    at: number
    exitCode: number | null
    cause: ChatAgentExitCause
    oom: boolean
  }
  /** Start times of the automatic resumes in the current window, oldest first. */
  attempts: number[]
  /** Why the last automatic resume did not bring the agent back. */
  lastFailure?: string
  /** Epoch ms of the next scheduled resume, while `restarting`. */
  nextAttemptAt?: number
  /** The session's history file is gone, so the agent cannot resume it; set on reads while it is not running. */
  sessionFileMissing?: true
  /** Orca kept this chat's history (first request and latest turns), so a new session can carry it. */
  savedHistory?: true
  /** The recipe the agent was launched with, without its env, so a Resume keeps its model and flags after Orca
   *  restarted. Only a read by pane key carries it. */
  launchConfig?: SleepingAgentLaunchConfig
}

export const CHAT_AGENT_RESTART_WINDOW_MS = 10 * 60_000
export const CHAT_AGENT_RESTART_MAX_ATTEMPTS = 3
/** Before the 1st, 2nd and 3rd resume in a window: a quick retry, then room for memory to free. */
const CHAT_AGENT_RESTART_DELAYS_MS = [2_000, 20_000, 60_000] as const

const SIGINT_EXIT = 130
const SIGKILL_EXIT = 137

export function classifyChatAgentExit(exitCode: number | null): ChatAgentExitCause {
  if (exitCode === null) {
    return 'gone'
  }
  if (exitCode === 0) {
    return 'clean'
  }
  if (exitCode === SIGINT_EXIT) {
    return 'interrupted'
  }
  return exitCode === SIGKILL_EXIT ? 'killed' : 'crashed'
}

/** The user ended it on purpose: offer, never restart behind their back. */
export function isDeliberateChatAgentExit(cause: ChatAgentExitCause): boolean {
  return cause === 'clean' || cause === 'interrupted'
}

/** Not resumed automatically: an exit on purpose, or one its own terminal gave no code for (maybe a /exit) unless the
 *  kernel killed it; a replaced terminal's exit (Orca restarted) counts as unplanned. */
export function isPlannedChatAgentExit(
  cause: ChatAgentExitCause,
  oom: boolean,
  sameTerminal: boolean
): boolean {
  return isDeliberateChatAgentExit(cause) || (cause === 'gone' && !oom && sameTerminal)
}

/** A finish the user caused: an exit on purpose, or a stop (Ctrl+Z) that still holds the session. */
export function isDeliberateChatAgentFinish(exitCode: number | null): boolean {
  return (
    isChatAgentSuspension(exitCode) || isDeliberateChatAgentExit(classifyChatAgentExit(exitCode))
  )
}

/** Whether a suspended agent's stop code: it still holds its session, so the watchdog does nothing. */
export function isChatAgentSuspension(exitCode: number | null): boolean {
  return isSuspendedAgentExitCode(exitCode)
}

/** The delay before the next automatic resume, or null when the window's cap is spent. */
export function nextChatAgentRestartDelay(attempts: readonly number[], now: number): number | null {
  const recent = attempts.filter((at) => now - at < CHAT_AGENT_RESTART_WINDOW_MS)
  if (recent.length >= CHAT_AGENT_RESTART_MAX_ATTEMPTS) {
    return null
  }
  return CHAT_AGENT_RESTART_DELAYS_MS[recent.length] ?? null
}

/** The attempts still inside the window, so a chat that ran fine for a while gets its full budget back. */
export function recentChatAgentRestarts(attempts: readonly number[], now: number): number[] {
  return attempts.filter((at) => now - at < CHAT_AGENT_RESTART_WINDOW_MS)
}
