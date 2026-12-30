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
  /** The screen's last `TERMINAL_MOVE_READ_ROWS` rows and its input, with `composer`. */
  read: (closingAt?: number) => Promise<TerminalInputRead | null | undefined>
  status: () => MoveStatus | null | undefined
  press: (key: string) => Promise<unknown>
  ask: (stake: { stops: boolean; loss: UnsentTerminalLoss | null }) => Promise<boolean>
  /** Saves the words where they outlive the terminal; false if it can't. Never drops earlier ones. */
  keep: (words: string) => Promise<boolean>
  isCancelled: () => boolean
}

export type TerminalChatMoveResult =
  /** `holds` reads the terminal again: whether its input and turn are still the ones settled here,
   *  and with `closes` has the host refuse typing from then on. `typed` is the host's count of it.
   *  `mayClose` answers for the turn alone, at the moment of the close. */
  | {
      kind: 'ready'
      typed: number
      holds: (closes?: boolean) => Promise<boolean>
      mayClose: () => boolean
    }
  /** The person said no, or no fact proves what closing would lose. The terminal stays; `words` are
   *  the last seen on its line. */
  | { kind: 'declined' | 'unknown' | 'unsaved'; words: string }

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

const replies = (status: MoveStatus): boolean =>
  status.state === 'working' && status.mainAgent?.state !== 'done'

const turnOf = (status: MoveStatus): number => status.turnStartedAt ?? status.stateStartedAt

/** Claude sends its queued messages as soon as it is stopped; Up puts them back on its line first.
 *  Its notice of them stands right above the input box; null when that is out of view. */
function holdsClaudeQueue(agent: string, read: TerminalInputRead): boolean | null {
  if (resolveNativeChatTranscriptAgent(agent) !== 'claude') {
    return false
  }
  const rows = read.tail ?? []
  const frames = rows.flatMap((row, index) => (COMPOSER_FRAME_LINE.test(row) ? [index] : []))
  const above = rows[(frames.at(-2) ?? 0) - 1]
  return above === undefined ? null : /^\s*⎿\s+Queued\b/.test(above)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Gets a terminal ready to close for its chat: asks about exactly what that loses, saves the
 *  words, and only then stops the reply. Reads and asks again whenever any of it changed. */
export async function readyTerminalForChat(
  move: TerminalChatMove
): Promise<TerminalChatMoveResult> {
  const { conversationId, isCancelled } = move
  let ownKeys = 0
  let words = ''
  const current = (): MoveStatus | null => {
    const status = move.status()
    return status?.providerSession?.id === conversationId ? status : null
  }
  const look = async (closingAt?: number) => {
    const read = await move.read(closingAt)
    const input = readUnsentTerminalInput(read)
    const status = current()
    if (!read || !input || !status) {
      return null
    }
    words = input.words
    // The host counts every typed key, whoever pressed it.
    return { read, input, status, typed: (read.composer?.typed ?? 0) - ownKeys }
  }
  let agreed: { turn: number | null; draft: string | null; typed: number } = {
    turn: null,
    draft: null,
    typed: 0
  }
  /** Presses a key only while the reply the person agreed to stop still runs. */
  const press = async (key: string): Promise<boolean> => {
    const now = current()
    if (!now || !replies(now) || turnOf(now) !== agreed.turn) {
      return false
    }
    ownKeys += 1
    await move.press(key)
    return true
  }
  let stops = 0
  let recalls = 0
  while (!isCancelled()) {
    const seen = await look()
    if (!seen) {
      return { kind: 'unknown', words }
    }
    const { read, input, status, typed } = seen
    const turn = status.state === 'done' ? null : turnOf(status)
    // A box hidden while the agent works is read again once it is stopped.
    const loss = replies(status) && !input.draft ? null : input.loss
    if (
      (turn !== null && turn !== agreed.turn) ||
      // The same label can stand for another picture, so typing since the yes asks again.
      (loss && (input.draft !== agreed.draft || typed !== agreed.typed))
    ) {
      if (!(await move.ask({ stops: turn !== null, loss }))) {
        return { kind: 'declined', words }
      }
      agreed = { turn, draft: input.draft, typed }
      stops = 0
      continue
    }
    if (!(await move.keep(input.words))) {
      return { kind: 'unsaved', words }
    }
    if (!replies(status)) {
      const isSettled = (now: MoveStatus | null): boolean =>
        now?.state === status.state && turnOf(now) === turnOf(status) && !replies(now)
      const total = typed + ownKeys
      const holds = async (closes = false): Promise<boolean> => {
        const again = await look(closes ? total : undefined)
        return (
          again?.input.draft === input.draft && again.typed === typed && isSettled(again.status)
        )
      }
      if (await holds()) {
        return { kind: 'ready', typed: total, holds, mayClose: () => isSettled(current()) }
      }
      continue
    }
    const queued = holdsClaudeQueue(move.agent, read)
    if (queued === null || stops === STOP_PRESSES || recalls === RECALL_PRESSES) {
      return { kind: 'unknown', words }
    }
    if (queued) {
      recalls += 1
      if (await press(UP)) {
        await sleep(RECALL_WAIT_MS)
      }
      continue
    }
    stops += 1
    const pressed =
      (await press(ESC)) && (!nativeChatStopSendsSecondEscape(move.agent) || (await press(ESC)))
    let overFor = 0
    for (let waited = 0; pressed && waited < STOP_WAIT_MS && !isCancelled(); waited += POLL_MS) {
      await sleep(POLL_MS)
      const after = current()
      overFor = after && !replies(after) ? overFor + POLL_MS : 0
      if (overFor >= STOP_SETTLE_MS || (after && turnOf(after) !== agreed.turn)) {
        break
      }
    }
  }
  return { kind: 'declined', words }
}
