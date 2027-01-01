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

type RunCallState = 'called' | 'answered'

function indexRunCalls(
  states: Map<string, RunCallState>,
  blocks: readonly NativeChatBlock[]
): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'tool-result':
        if (block.callId !== undefined) {
          states.set(block.callId, 'answered')
        }
        break
      case 'tool-call':
        if (block.callId !== undefined && !states.has(block.callId)) {
          states.set(block.callId, 'called')
        }
        break
      case 'background-task':
      case 'image-ref':
      case 'subagent':
      case 'subagent-group':
      case 'text':
        break
    }
  }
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
  let mutableAssistantIndex = -1
  let clonedAssistantIndex = -1
  let runCalls: Map<string, RunCallState> | undefined
  for (const message of messages) {
    const kind = kinds?.get(message) ?? nativeChatToolFoldKind(message)
    if (kind === 'orphan') {
      output.push(message)
      mutableAssistantIndex = -1
      clonedAssistantIndex = -1
      runCalls = undefined
      continue
    }
    // Grouped rows bring their kinds, and grouping has already split them by turn.
    if (
      !kinds &&
      (kind === 'tool' || kind === 'sidecar') &&
      mutableAssistantIndex >= 0 &&
      !nativeChatTurnsMayJoin(output[mutableAssistantIndex]!.turnItemId, message.turnItemId)
    ) {
      mutableAssistantIndex = -1
      clonedAssistantIndex = -1
      runCalls = undefined
    }
    if (kind === 'sidecar' && mutableAssistantIndex >= 0) {
      const index = mutableAssistantIndex
      const assistant = output[index]
      if (assistant?.role === 'assistant') {
        const results = message.blocks.filter(isToolResultBlock)
        sources.append(index, assistant, message, results, output.length, output.length)
        if (clonedAssistantIndex !== index) {
          output[index] = { ...assistant, blocks: [...assistant.blocks] }
          clonedAssistantIndex = index
        }
        output[index].blocks.push(...results)
        if (runCalls) {
          indexRunCalls(runCalls, results)
        }
        recordFoldedPosition(output[index], message)
        output.push({
          ...message,
          blocks: message.blocks.filter((block) => !isToolResultBlock(block))
        })
        continue
      }
    }
    if (kind === 'tool' && mutableAssistantIndex >= 0) {
      const index = mutableAssistantIndex
      const assistant = output[index]
      if (assistant?.role !== 'assistant') {
        output.push(message)
        mutableAssistantIndex = -1
        clonedAssistantIndex = -1
        runCalls = undefined
        continue
      }
      sources.append(index, assistant, message, message.blocks, output.length)
      if (clonedAssistantIndex !== index) {
        output[index] = { ...assistant, blocks: [...assistant.blocks] }
        clonedAssistantIndex = index
      }
      output[index]!.blocks.push(...message.blocks)
      if (runCalls) {
        indexRunCalls(runCalls, message.blocks)
      }
      recordFoldedPosition(output[index]!, message)
      continue
    }
    // The agent's call and this task are one command, split when it outran its step: the step takes its end.
    const ended = kind === 'pass' ? finishedOwnCall(message) : undefined
    const owner = ended && mutableAssistantIndex >= 0 ? output[mutableAssistantIndex] : undefined
    if (ended && owner && nativeChatTurnsMayJoin(owner.turnItemId, message.turnItemId)) {
      if (!runCalls) {
        runCalls = new Map()
        indexRunCalls(runCalls, owner.blocks)
      }
      if (runCalls.get(ended.taskId) === 'called') {
        if (clonedAssistantIndex !== mutableAssistantIndex) {
          output[mutableAssistantIndex] = { ...owner, blocks: [...owner.blocks] }
          clonedAssistantIndex = mutableAssistantIndex
        }
        const target = output[mutableAssistantIndex]!
        target.blocks.push({
          type: 'tool-result',
          callId: ended.taskId,
          output: ended.summary ?? ''
        })
        runCalls.set(ended.taskId, 'answered')
        recordFoldedPosition(target, message)
        continue
      }
    }
    output.push(message)
    if (message.role === 'assistant') {
      mutableAssistantIndex = output.length - 1
      clonedAssistantIndex = -1
      runCalls = undefined
    } else if (kind !== 'pass') {
      mutableAssistantIndex = -1
      clonedAssistantIndex = -1
      runCalls = undefined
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
