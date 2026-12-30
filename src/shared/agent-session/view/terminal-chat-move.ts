import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import {
  nativeChatStopSendsSecondEscape,
  resolveNativeChatTranscriptAgent
} from '../../native-chat/native-chat-agent-support'
import { COMPOSER_FRAME_LINE } from '../../terminal/input/terminal-composer-draft'
import {
  readUnsentTerminalInput,
  type TerminalInputRead,
  type UnsentTerminalLoss
} from './unsent-terminal-input'

type MoveStatus = Pick<
  AgentStatusEntry,
  'state' | 'mainAgent' | 'providerSession' | 'turnStartedAt' | 'stateStartedAt'
>

/** What moving a terminal's conversation to a chat needs from the device that asks for it. */
export type TerminalChatMove = {
  agent: string
  conversationId: string
  /** The screen's last `TERMINAL_MOVE_READ_ROWS` rows and its input. */
  read: () => Promise<TerminalInputRead | null | undefined>
  status: () => MoveStatus | null | undefined
  press: (key: string) => Promise<unknown>
  ask: (stake: { stops: boolean; loss: UnsentTerminalLoss | null }) => Promise<boolean>
  /** Saves the words where they outlive the terminal, in place of an earlier call's; false if it can't. */
  keep: (words: string) => Promise<boolean>
  isCancelled: () => boolean
}

export type TerminalChatMoveResult =
  /** `mayClose` holds until another reply or conversation begins. */
  | { kind: 'ready'; mayClose: () => boolean }
  /** The person said no, or no fact proves what closing would lose. The terminal stays. */
  | { kind: 'declined' | 'unknown' | 'unsaved' }

/** Reaches past a tall unsent message to the notice above it. */
export const TERMINAL_MOVE_READ_ROWS = 60

const ESC = '\x1b'
const UP = '\x1b[A'
const STOP_PRESSES = 3
const RECALL_PRESSES = 12
const STOP_WAIT_MS = 5_000
// An agent may start its next queued message right after a stop.
const STOP_SETTLE_MS = 1_000
const POLL_MS = 100
const RECALL_WAIT_MS = 300

/** Whether closing the agent's terminal stops a reply, a question to the person, or background work. */
export function closingStopsAgentWork(status: Pick<AgentStatusEntry, 'state'>): boolean {
  return status.state !== 'done'
}

const replyRuns = (status: MoveStatus): boolean =>
  closingStopsAgentWork(status) && status.mainAgent?.state !== 'done'

const turnOf = (status: MoveStatus): number => status.turnStartedAt ?? status.stateStartedAt

/** Claude sends its queued messages as soon as it is stopped; Up puts them back on its line first.
 *  Its notice of them stands right above the input box. */
function holdsClaudeQueue(agent: string, read: TerminalInputRead): boolean {
  if (resolveNativeChatTranscriptAgent(agent) !== 'claude') {
    return false
  }
  const rows = read.tail ?? []
  const bottom = rows.findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
  const top = rows
    .slice(0, Math.max(0, bottom))
    .findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
  return /^\s*⎿\s+Queued\b/.test(rows[top - 1] ?? '')
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Gets a terminal ready to close for its chat: asks about exactly what that loses, saves the
 *  words, and only then stops the reply. Reads and asks again whenever any of it changed. */
export async function readyTerminalForChat(
  move: TerminalChatMove
): Promise<TerminalChatMoveResult> {
  const { conversationId, isCancelled, status: readStatus } = move
  const current = (): MoveStatus | null => {
    const status = readStatus()
    return status?.providerSession?.id === conversationId ? status : null
  }
  let agreedTurn: number | null = null
  let agreedLoss = ''
  let presses = 0
  let recalls = 0
  // Dismissing a question ends its turn, though Claude may report it working for good.
  let dismissedTurn: number | null = null
  const runs = (status: MoveStatus): boolean =>
    replyRuns(status) && !(status.state === 'working' && turnOf(status) === dismissedTurn)
  while (!isCancelled()) {
    const read = await move.read()
    const input = readUnsentTerminalInput(read)
    const status = current()
    if (!read || !input || !status) {
      return { kind: 'unknown' }
    }
    const running = runs(status)
    const turn = closingStopsAgentWork(status) ? turnOf(status) : null
    // A question to the person covers the input box; it shows again once the reply is stopped.
    const lossKey = running && !read.draft ? '' : input.lossKey
    if ((turn !== null && turn !== agreedTurn) || (lossKey !== '' && lossKey !== agreedLoss)) {
      if (!(await move.ask({ stops: turn !== null, loss: lossKey ? input.loss : null }))) {
        return { kind: 'declined' }
      }
      agreedTurn = turn
      agreedLoss = lossKey
      presses = 0
      continue
    }
    if (!(await move.keep(input.words))) {
      return { kind: 'unsaved' }
    }
    if (!running) {
      return {
        kind: 'ready',
        mayClose: () => {
          const now = current()
          return (
            now !== null &&
            !runs(now) &&
            (!closingStopsAgentWork(now) || turnOf(now) === agreedTurn)
          )
        }
      }
    }
    if (holdsClaudeQueue(move.agent, read)) {
      if (recalls === RECALL_PRESSES) {
        return { kind: 'unknown' }
      }
      recalls += 1
      await move.press(UP)
      await sleep(RECALL_WAIT_MS)
      continue
    }
    if (presses === STOP_PRESSES) {
      return { kind: 'unknown' }
    }
    // Saving took a moment; the yes was for this reply only.
    const now = current()
    if (!now || !runs(now) || turnOf(now) !== agreedTurn) {
      continue
    }
    dismissedTurn = now.state === 'working' ? dismissedTurn : agreedTurn
    presses += 1
    await move.press(ESC)
    if (nativeChatStopSendsSecondEscape(move.agent)) {
      await move.press(ESC)
    }
    let overFor = 0
    for (let waited = 0; waited < STOP_WAIT_MS && !isCancelled(); waited += POLL_MS) {
      await sleep(POLL_MS)
      const after = current()
      overFor = after && !runs(after) ? overFor + POLL_MS : 0
      if (overFor >= STOP_SETTLE_MS || (after && turnOf(after) !== agreedTurn)) {
        break
      }
    }
  }
  return { kind: 'declined' }
}
