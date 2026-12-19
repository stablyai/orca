import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import type { AgentSessionLatestTurn } from '../agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../background-tasks/agent-session-background-task-wire'
import {
  runningStructuredAgentSessionTurnId,
  runningStructuredAgentSessionTurnScope
} from './structured-agent-session-live-turn'
import { isCommandToolName } from '../../native-chat/tools/native-chat-tool-activity'
import { createToolInputDisplay } from '../../native-chat/tools/native-chat-tool-summary'

const PRIMARY_COMMAND_PREFIX = 'codex-command:primary:'

export function codexPrimaryCommandTaskId(callId: string): string {
  return `${PRIMARY_COMMAND_PREFIX}${encodeURIComponent(callId)}`
}

/** Older hosts list foreground shells too; their journal still identifies which turn owns one. */
export function structuredSessionForegroundCommands(
  roster: AgentSessionBackgroundTaskState | null | undefined,
  source: { items: readonly AgentJournalRenderItem[]; latestTurn?: AgentSessionLatestTurn | null }
): ReadonlySet<string> {
  const foreground = new Set<string>()
  const turnId = runningStructuredAgentSessionTurnId(source)
  if (turnId === null || !roster) {
    return foreground
  }
  const scope = runningStructuredAgentSessionTurnScope(source)
  const owningTurnItems = new Map<string, string>()
  for (const item of source.items) {
    if (
      isRootAgentJournalItem(item) &&
      item.body.kind === 'tool-call' &&
      item.body.callId &&
      item.turnScope?.kind === 'turn'
    ) {
      owningTurnItems.set(codexPrimaryCommandTaskId(item.body.callId), item.turnScope.turnItemId)
    }
  }
  const firstObserved = new Map(
    (roster.children ?? []).flatMap((child) =>
      child.providerId ? [[child.providerId, child.firstObservedAt] as const] : []
    )
  )
  const ids = new Set([
    ...(roster.tasks ?? []).map((task) => task.id),
    ...(roster.children ?? []).flatMap((child) => child.providerId ?? [])
  ])
  for (const id of ids) {
    if (!id.startsWith(PRIMARY_COMMAND_PREFIX)) {
      continue
    }
    const observedAt = firstObserved.get(id)
    const owningTurnItem = owningTurnItems.get(id)
    const earlierTurn =
      owningTurnItem !== undefined && scope.kind === 'turn'
        ? owningTurnItem !== scope.turnItemId
        : observedAt !== undefined &&
          source.latestTurn != null &&
          observedAt < source.latestTurn.observedAt
    // With no ownership yet, keep an older host's start frame in the tool row until the turn ends.
    if (!earlierTurn) {
      foreground.add(id)
    }
  }
  return foreground
}

export type StructuredSessionRunningCommand = {
  /** The tool call's id. */
  id: string
  title: string
  /** The title is the command line, not the provider's description of it. */
  titleIsCommand: boolean
  startedAt: number
}

export type StructuredSessionRunningCommands = {
  running: readonly StructuredSessionRunningCommand[]
  /** Calls the provider moved to the background, whose own rows now stand for them. */
  moved: ReadonlySet<string>
}

const NO_RUNNING_COMMANDS: StructuredSessionRunningCommands = { running: [], moved: new Set() }

/** The main agent's shell calls still running in the live turn, oldest first. Walks the loaded rows
 *  back only to the turn's start (or the first loaded row). */
export function structuredSessionRunningCommands(
  items: readonly AgentJournalRenderItem[],
  turnId: string | null,
  turnItemId?: string
): StructuredSessionRunningCommands {
  const found: StructuredSessionRunningCommand[] = []
  const moved = new Set<string>()
  for (let index = turnId === null ? -1 : items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    const { body, turnScope } = item
    if (
      item.itemId === turnItemId ||
      (body.kind === 'turn' && body.turnId === turnId) ||
      (turnItemId !== undefined &&
        turnScope?.kind === 'turn' &&
        turnScope.turnItemId !== turnItemId)
    ) {
      break
    }
    // Claude lists a moved command's task before its call returns; the walk meets the task first.
    for (const block of body.kind === 'message' ? body.blocks : []) {
      if (block.type === 'background-task' && block.parentToolUseId) {
        moved.add(block.parentToolUseId)
      }
    }
    if (
      body.kind === 'tool-call' &&
      body.state === 'running' &&
      body.callId &&
      !moved.has(body.callId) &&
      isRootAgentJournalItem(item) &&
      isCommandToolName(body.name)
    ) {
      const { input } = body
      const description =
        input && typeof input === 'object' && 'description' in input ? input.description : undefined
      const described = typeof description === 'string' ? description.trim() : ''
      found.push({
        id: body.callId,
        title: described || createToolInputDisplay(body.input).label || body.name,
        titleIsCommand: !described,
        startedAt: item.observedAt
      })
    }
  }
  // A fresh empty list would re-arm the island's grace on every revision.
  const running = found.length ? found.toReversed() : NO_RUNNING_COMMANDS.running
  return running.length || moved.size ? { running, moved } : NO_RUNNING_COMMANDS
}
