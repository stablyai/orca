import { nativeChatAskRunBlocks } from '../input/questions/native-chat-ask-row'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolCallBlock
} from '../native-chat-types'
import { describeLatestToolCall, selectActiveToolCall } from './native-chat-tool-activity'
import { nativeChatToolRunIconName, type NativeChatToolIconName } from './native-chat-tool-icon'
import {
  nativeChatToolRunOutcome,
  type NativeChatToolRunOutcome
} from './native-chat-tool-run-outcome'
import { countToolCalls } from './native-chat-tool-summary'

/** `NATIVE_CHAT_TOOL_ACTIVITY_COPY` key for a run with no per-tool sentence. */
export type NativeChatToolRunFallbackLabel = 'result' | 'countOne' | 'countN'

export type NativeChatToolRunHeader = NativeChatToolRunOutcome & {
  asks: NativeChatBlock[]
  /** Blocks the header summarizes: asks render as their own row. */
  work: NativeChatBlock[]
  askIsActive: boolean
  live: boolean
  callCount: number
  fallbackLabel: NativeChatToolRunFallbackLabel
  latestCallLabel: string | null
  iconName: NativeChatToolIconName | null
  /** The live trailing run's running calls; the header names them with a clock. */
  step?: NativeChatLiveStep
  /** The live trailing run is between structured calls, so it reads settled. */
  gap: boolean
}

export type NativeChatLiveStep = {
  calls: NativeChatToolCallBlock[]
  newest: NativeChatToolCallBlock
  /** Oldest running call's host start; null when any lacks one. */
  startedAt: number | null
}

/** Projected structured calls carry `startedAt` (`NativeChatTimedToolCallBlock`); stored blocks do not. */
function callStartedAt(call: NativeChatToolCallBlock): number | undefined {
  const startedAt: unknown = Reflect.get(call, 'startedAt')
  return typeof startedAt === 'number' ? startedAt : undefined
}

/** The running, non-Diff calls among `calls` as one live step. */
export function nativeChatLiveStepOf(
  calls: readonly NativeChatToolCallBlock[]
): NativeChatLiveStep | undefined {
  const running = calls.filter((call) => call.state === 'running' && call.name !== 'Diff')
  const newest = running.at(-1)
  if (!newest) {
    return undefined
  }
  const starts = running.map(callStartedAt)
  const startedAt = starts.every((start): start is number => start !== undefined)
    ? Math.min(...starts)
    : null
  return { calls: running, newest, startedAt }
}

export function nativeChatToolRunHeader(
  blocks: NativeChatBlock[],
  context: {
    activeTurnIsWorking?: boolean
    trailing?: boolean
    /** An ask split off before these blocks arrived is still waiting. */
    askPending?: boolean
    /** The caller draws `step` and `gap` itself, so skip the latest call's words then. */
    skipLatestLabel?: boolean
  }
): NativeChatToolRunHeader {
  const { activeTurnIsWorking, trailing } = context
  const { asks, unansweredAsks, work } = nativeChatAskRunBlocks(blocks)
  const askIsActive =
    context.askPending === true ||
    selectActiveToolCall(unansweredAsks, { activeTurnIsWorking }) !== null
  // Keep the trailing run live between calls; without a running unblocked turn, fall back to call state.
  const liveTrailing = activeTurnIsWorking === true && !askIsActive && trailing !== false
  const live =
    activeTurnIsWorking === true && !askIsActive
      ? trailing !== false
      : selectActiveToolCall(work, { activeTurnIsWorking }) !== null
  const callCount = countToolCalls(work)
  const calls = work.filter(isToolCallBlock)
  const step = liveTrailing ? nativeChatLiveStepOf(calls) : undefined
  // Lifecycle-less (legacy, terminal-backed) calls keep the live header between calls.
  const gap =
    liveTrailing &&
    step === undefined &&
    calls.length > 0 &&
    calls.every((call) => call.state != null || call.name === 'Diff')
  // Keep the latest call named between calls, even if it finished within one frame.
  const latestCall = live && !(context.skipLatestLabel && (step || gap)) ? calls.at(-1) : undefined
  return {
    ...nativeChatToolRunOutcome(work, { activeTurnIsWorking }),
    asks,
    work,
    askIsActive,
    live,
    callCount,
    fallbackLabel: callCount === 0 ? 'result' : callCount === 1 ? 'countOne' : 'countN',
    latestCallLabel: latestCall ? describeLatestToolCall(latestCall) : null,
    // Whole-run category; completion state belongs to the trailing mark.
    iconName: nativeChatToolRunIconName(calls),
    ...(step ? { step } : {}),
    gap
  }
}
