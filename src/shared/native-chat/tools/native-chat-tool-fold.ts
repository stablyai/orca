import { isAgentSessionReplyBoundary } from '../../agent-session/journal/agent-session-reply-boundary'
import {
  isBackgroundTaskBlock,
  isSubagentGroupBlock,
  isToolCallBlock,
  isToolResultBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../native-chat-types'
import { PendingToolCalls } from './native-chat-tool-pairs'
import { backgroundTaskFallbackText } from '../input/task-lists/native-chat-background-task-row'
import { isAskWrittenInProse } from '../input/questions/native-chat-ask-row'
import { isKnownHarnessInjectedUserTurnText } from '../../agent-session/journal/harness-injected-user-turns'
import { isNoiseMessage } from '../transcript/messages/native-chat-noise'
import { isTaskListProviderFrame } from '../input/task-lists/native-chat-task-list-frames'
import { isWordlessProviderFrameMessage } from '../transcript/notices/native-chat-provider-frame-summary'
import {
  FoldedToolResultSources,
  type NativeChatOrphanOrigin
} from './native-chat-folded-tool-results'

function isToolOnlyMessage(message: NativeChatMessage): boolean {
  return (
    message.blocks.length > 0 &&
    message.blocks.every((block) => isToolCallBlock(block) || isToolResultBlock(block))
  )
}

function isHarnessSidecarToolMessage(message: NativeChatMessage): boolean {
  if (
    message.role !== 'user' ||
    isInterruptionBoundary(message) ||
    !message.blocks.some(isToolResultBlock)
  ) {
    return false
  }
  const textBlocks = message.blocks.filter((block) => block.type === 'text')
  return (
    textBlocks.length > 0 &&
    message.blocks.every(
      (block) =>
        isToolResultBlock(block) ||
        (block.type === 'text' && isKnownHarnessInjectedUserTurnText(block.text))
    )
  )
}

/** Mid-turn roster chrome must not end the tool run that later messages join. */
function isSubagentRosterMessage(message: NativeChatMessage): boolean {
  return message.blocks.some(isSubagentGroupBlock)
}

function isBackgroundTaskMessage(message: NativeChatMessage): boolean {
  return message.blocks.some(isBackgroundTaskBlock)
}

/** Invisible stored events cannot split runs; plan updates do because desktop renders their task list in place, and a reply boundary does so a wakeup's calls stay out of the earlier reply. */
export function isUndrawnProviderFrameMessage(message: NativeChatMessage): boolean {
  return (
    isWordlessProviderFrameMessage(message) &&
    !isAgentSessionReplyBoundary(message) &&
    !message.blocks.some(
      (block) => block.type === 'text' && isTaskListProviderFrame(block.providerFrame)
    )
  )
}

function isInterruptionBoundary(message: NativeChatMessage): boolean {
  return message.blocks.some(
    (block) =>
      block.type === 'text' && block.text.trim().toLowerCase().startsWith('[request interrupted')
  )
}

/** A run drawn at its assistant row can hold calls newer than rows drawn below it. */
function recordFoldedPosition(target: NativeChatMessage, folded: NativeChatMessage): void {
  if (folded.journalPosition) {
    target.foldedJournalPosition = folded.journalPosition
  }
}

export type NativeChatToolFoldKind =
  | 'orphan'
  | 'sidecar'
  | 'tool'
  | 'assistant'
  | 'pass'
  | 'boundary'

export type NativeChatToolFoldKinds = Pick<
  ReadonlyMap<NativeChatMessage, NativeChatToolFoldKind>,
  'get'
>

export function nativeChatToolFoldKind(message: NativeChatMessage): NativeChatToolFoldKind {
  if (message.unpairedToolResults) {
    return 'orphan'
  }
  if (isHarnessSidecarToolMessage(message)) {
    return 'sidecar'
  }
  if (isToolOnlyMessage(message)) {
    return 'tool'
  }
  if (message.role === 'assistant') {
    return 'assistant'
  }
  return isSubagentRosterMessage(message) ||
    isBackgroundTaskMessage(message) ||
    isUndrawnProviderFrameMessage(message) ||
    (isNoiseMessage(message) && !isInterruptionBoundary(message))
    ? 'pass'
    : 'boundary'
}

/** Tool rows never join a reply from another turn: a turn the agent starts itself has no prompt row between. */
export function nativeChatTurnsMayJoin(head: string | undefined, row: string | undefined): boolean {
  return head === row || head === undefined || row === undefined
}

/** A finished command whose task is the agent's own call under the same id, not one that call launched. */
function finishedOwnCall(message: NativeChatMessage): NativeChatBackgroundTaskBlock | undefined {
  if (message.blocks.length === 0 || message.blocks.length > 2) {
    return undefined
  }
  let task: NativeChatBackgroundTaskBlock | undefined
  let twinText: string | undefined
  for (const block of message.blocks) {
    switch (block.type) {
      case 'background-task':
        if (task) {
          return undefined
        }
        task = block
        break
      case 'text':
        if (twinText !== undefined) {
          return undefined
        }
        twinText = block.text
        break
      case 'image-ref':
      case 'subagent':
      case 'subagent-group':
      case 'tool-call':
      case 'tool-result':
        return undefined
    }
  }
  if (
    !task ||
    !task.taskId ||
    task.parentToolUseId !== task.taskId ||
    task.kind !== 'command' ||
    task.state !== 'done' ||
    task.outputFile !== undefined
  ) {
    return undefined
  }
  return twinText === undefined || twinText === backgroundTaskFallbackText(task) ? task : undefined
}

function indexRunCalls(pending: PendingToolCalls, blocks: readonly NativeChatBlock[]): void {
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'tool-call') {
      pending.add(index, block)
    } else if (block.type === 'tool-result') {
      pending.take(block.callId)
    }
  }
}

/** The assistant row that the tool rows after it still join. */
type OpenTurn = {
  index: number
  /** Whether the row is already this fold's own copy, so its blocks may grow. */
  copied: boolean
  /** Its unanswered calls, indexed once a finished command asks for them. */
  calls?: PendingToolCalls
}

/** Moves `blocks` of a later row into the open turn. */
function joinTurn(
  output: NativeChatMessage[],
  sources: FoldedToolResultSources,
  turn: OpenTurn,
  message: NativeChatMessage,
  blocks: readonly NativeChatBlock[],
  sourceRow?: number
): void {
  let target = output[turn.index]!
  sources.append(turn.index, target, message, blocks, output.length, sourceRow)
  if (!turn.copied) {
    target = { ...target, blocks: [...target.blocks] }
    output[turn.index] = target
    turn.copied = true
  }
  target.blocks.push(...blocks)
  recordFoldedPosition(target, message)
}

/** The latest end, as overlapping tools can finish out of row order; unknown while the newest tool's is. */
export function foldedToolEnd(
  end: number | undefined,
  { completedAt }: NativeChatMessage
): number | undefined {
  return completedAt === undefined ? undefined : Math.max(end ?? completedAt, completedAt)
}

/** Fold consecutive tool-only messages into their preceding assistant turn. */
export function foldToolMessages(
  messages: readonly NativeChatMessage[],
  allocatedIds?: ReadonlySet<string>,
  kinds?: NativeChatToolFoldKinds,
  recordOrphan?: (origin: NativeChatOrphanOrigin) => void
): NativeChatMessage[] {
  const output: NativeChatMessage[] = []
  const sources = new FoldedToolResultSources(messages, allocatedIds, recordOrphan)
  let open: OpenTurn | undefined

  for (const message of messages) {
    const kind = kinds?.get(message) ?? nativeChatToolFoldKind(message)
    if (kind === 'orphan') {
      output.push(message)
      open = undefined
      continue
    }
    if (
      open &&
      (kind === 'tool' || kind === 'sidecar') &&
      // Grouped rows bring their kinds, and grouping has already split them by turn.
      (kinds || nativeChatTurnsMayJoin(output[open.index]!.turnItemId, message.turnItemId))
    ) {
      const blocks = kind === 'tool' ? message.blocks : message.blocks.filter(isToolResultBlock)
      joinTurn(output, sources, open, message, blocks, kind === 'tool' ? undefined : output.length)
      if (kind === 'tool') {
        const target = output[open.index]!
        target.completedAt = foldedToolEnd(target.completedAt, message)
      }
      if (open.calls) {
        indexRunCalls(open.calls, blocks)
      }
      if (kind === 'sidecar') {
        output.push({
          ...message,
          blocks: message.blocks.filter((block) => !isToolResultBlock(block))
        })
      }
      continue
    }
    // The agent's call and this task are one command, split when it outran its step: the step takes its end.
    const ended = kind === 'pass' ? finishedOwnCall(message) : undefined
    if (ended && open) {
      const owner = output[open.index]!
      if (nativeChatTurnsMayJoin(owner.turnItemId, message.turnItemId)) {
        if (!open.calls) {
          open.calls = new PendingToolCalls()
          indexRunCalls(open.calls, owner.blocks)
        }
        if (open.calls.take(ended.taskId) !== undefined) {
          const result = { type: 'tool-result' as const, callId: ended.taskId }
          joinTurn(output, sources, open, message, [{ ...result, output: ended.summary ?? '' }])
          continue
        }
      }
    }
    output.push(message)
    if (message.role === 'assistant') {
      open = { index: output.length - 1, copied: false }
    } else if (kind !== 'pass') {
      open = undefined
    }
  }
  return sources.project(output)
}

export function splitNativeChatBlocks(blocks: readonly NativeChatBlock[]): {
  prose: NativeChatBlock[]
  tools: NativeChatBlock[]
} {
  let prose: NativeChatBlock[]
  let tools: NativeChatBlock[]
  if (blocks.length === 1) {
    const block = blocks[0]!
    const tool = isToolCallBlock(block) || isToolResultBlock(block)
    prose = tool ? [] : [block]
    tools = tool ? [block] : []
  } else {
    prose = []
    tools = []
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!
      if (isToolCallBlock(block) || isToolResultBlock(block)) {
        tools.push(block)
      } else {
        prose.push(block)
      }
    }
  }
  return {
    prose,
    tools: tools.filter((block) => !isAskWrittenInProse(block, blocks))
  }
}
