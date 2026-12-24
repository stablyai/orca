// Shared passive background-wait classification and English fallback formatting for live turn lines.

import type { AgentSessionTurnBackgroundWaitActivity } from '../../../agent-session/agent-session-wire'

export function hasNativeChatBackgroundWait(
  wait: AgentSessionTurnBackgroundWaitActivity | null | undefined
): wait is AgentSessionTurnBackgroundWaitActivity {
  return wait != null && (wait.backgroundTasks > 0 || wait.subagents > 0)
}

export function sameNativeChatBackgroundWait(
  left: AgentSessionTurnBackgroundWaitActivity | null | undefined,
  right: AgentSessionTurnBackgroundWaitActivity | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  return (
    left?.backgroundTasks === right?.backgroundTasks &&
    left?.subagents === right?.subagents &&
    Boolean(left?.commandsOnly) === Boolean(right?.commandsOnly)
  )
}

function englishCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`
}

/** English fallback label for older clients and non-localized surfaces. */
export function formatNativeChatBackgroundWaitLabel(
  wait: AgentSessionTurnBackgroundWaitActivity
): string {
  const { subagents, backgroundTasks, commandsOnly } = wait
  const taskPart =
    backgroundTasks > 0
      ? commandsOnly
        ? englishCount(backgroundTasks, 'command', 'commands')
        : englishCount(backgroundTasks, 'background task', 'background tasks')
      : null
  const subagentPart = subagents > 0 ? englishCount(subagents, 'subagent', 'subagents') : null
  if (subagentPart && taskPart) {
    return `Waiting on ${subagentPart} and ${taskPart}`
  }
  if (subagentPart) {
    return `Waiting on ${subagentPart}`
  }
  if (taskPart) {
    return `Waiting on ${taskPart}`
  }
  return ''
}
