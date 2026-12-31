// Agents open in the workspaces under a bot's home (handed to it), here or on a paired computer: they
// work for the bot, so Activity shows the live ones as workers and their approvals reach Needs you.
// One another coordinator started keeps that Dispatch: its mail still goes to that coordinator, and
// the bot takes it over by asking it (the take-over skill), never by rewriting the Dispatch.
import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../agent-status/contracts/agent-status-freshness'
import { agentRowDotState } from '../../agent-row-dot-state'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
} from '../../agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { parseAskFromStatus } from '../../native-chat/input/native-chat-ask'
import { getWorktreePathBasenameFromId } from '../../worktree/id'
import { botWorkerTool, clipActivityTitle } from './bot-activity-recorded-workers'
import type { BotActivityStatus, BotWorkerRow } from './bot-activity-model'

export type BotHandedAgentObservation = {
  paneKey: string
  /** With its open question's full input, which its title can read. */
  entry: BotActivityStatus & Pick<AgentStatusEntry, 'interactivePrompt'>
  worktreeId: string
  /** A Dispatch's task, when another coordinator started it. */
  taskTitle?: string
  /** The session's own name (rename, chat or live title); absent from older hosts. */
  title?: string
  /** The paired computer it runs on; absent on this computer. */
  hostId?: `runtime:${string}`
  /** Durable bot chat session that created this workspace, when stamped on a paired workspace. */
  originChatSessionId?: string
}

export function handedAgentRows(
  agents: readonly BotHandedAgentObservation[],
  now = Date.now()
): BotWorkerRow[] {
  return agents.flatMap((agent) => {
    const dot = agentRowDotState(agent.entry.state, agent.entry.workingMode)
    if (dot === 'done' || dot === 'failed') {
      return []
    }
    const observedAt = agent.entry.evidenceObservedAt ?? agent.entry.updatedAt
    if (
      (dot === 'working' || dot === 'monitoring') &&
      (agent.entry.restoredUnconfirmed === true || (!agent.hostId && observedAt !== undefined))
    ) {
      const fresh = isAgentStatusFresh(
        {
          state: agent.entry.state,
          ...(agent.entry.workingMode ? { workingMode: agent.entry.workingMode } : {}),
          ...(agent.entry.agentType !== undefined ? { agentType: agent.entry.agentType } : {}),
          ...(agent.entry.mainAgent !== undefined ? { mainAgent: agent.entry.mainAgent } : {}),
          updatedAt: observedAt ?? now,
          ...(agent.entry.evidenceObservedAt !== undefined
            ? { evidenceObservedAt: agent.entry.evidenceObservedAt }
            : {}),
          restoredUnconfirmed: agent.entry.restoredUnconfirmed,
          structuredHostOwned: agent.entry.structuredHostOwned
        },
        now
      )
      if (!fresh) {
        return []
      }
    }
    return [
      {
        kind: 'worker' as const,
        key: `agent:${agent.hostId ?? 'local'}:${agent.paneKey}`,
        // Not this bot's Dispatch: nothing for its Stop to stop.
        dispatchId: '',
        title: clipActivityTitle(handedAgentTitle(agent)),
        dot,
        // It was started in its own workspace, before the bot had it.
        origin: { kind: 'session' as const, label: worktreeFolderName(agent.worktreeId) },
        paneKey: agent.paneKey,
        workspaceId: agent.worktreeId,
        ...(agent.hostId ? { hostId: agent.hostId } : {}),
        at: agent.entry.stateStartedAt ?? 0,
        worker: null,
        ...botWorkerTool(agent.entry, dot),
        ...(!agent.hostId && observedAt !== undefined ? { evidenceObservedAt: observedAt } : {}),
        ...(agent.entry.restoredUnconfirmed === true ? { restoredUnconfirmed: true } : {}),
        ...(agent.entry.structuredHostOwned === true ? { structuredHostOwned: true as const } : {}),
        ...(agent.entry.agentType !== undefined ? { agentType: agent.entry.agentType } : {}),
        ...(agent.entry.mainAgent !== undefined ? { mainAgent: agent.entry.mainAgent } : {}),
        ...(agent.entry.claudeTaskWakeupPending !== undefined
          ? { claudeTaskWakeupPending: agent.entry.claudeTaskWakeupPending }
          : {})
      }
    ]
  })
}

/** Orca writes these prompts itself (mail, restart notes), so they never name the agent's work. */
function isOrcaWrittenPrompt(prompt: string): boolean {
  return (
    prompt.startsWith('──── From: ') ||
    prompt.startsWith(AGENT_SESSION_RESTART_CONTINUATION_MESSAGE) ||
    prompt.startsWith(AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE)
  )
}

function handedAgentTitle(agent: BotHandedAgentObservation): string {
  const question = parseAskFromStatus(agent.entry.interactivePrompt, agent.entry.toolName)
    ?.questions[0]?.question
  const prompt = agent.entry.prompt.trim()
  return (
    agent.taskTitle ||
    agent.title ||
    question ||
    (prompt && !isOrcaWrittenPrompt(prompt) ? prompt : '') ||
    worktreeFolderName(agent.worktreeId)
  )
}

/** A worktree id is `<repo>::<path>`; its folder is what the sidebar names it by default. */
function worktreeFolderName(worktreeId: string): string {
  return getWorktreePathBasenameFromId(worktreeId) ?? worktreeId
}
