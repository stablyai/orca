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

export type TerminalChatMove = {
  agent: string
  conversationId: string
  read: (closingAt?: number | null) => Promise<TerminalInputRead | null | undefined>
  status: () => MoveStatus | null | undefined
  press: (key: string) => Promise<unknown>
  ask: (stake: { stops: boolean; loss: UnsentTerminalLoss | null }) => Promise<boolean>
  keep: (words: string) => Promise<boolean>
  isCancelled: () => boolean
}

export type TerminalChatMoveResult =
  | {
      kind: 'ready'
      typed: number
      holds: (closes?: boolean) => Promise<boolean>
      mayClose: () => boolean
      claimHolds: () => boolean
      release: () => void
    }
  | { kind: 'declined' | 'unknown' | 'unsaved'; words: string }

export const TERMINAL_MOVE_READ_ROWS = 60
export const TERMINAL_CLOSE_CLAIM_BUDGET_MS = 2_000

const [ESC, UP, STOP_PRESSES, RECALL_PRESSES] = ['\x1b', '\x1b[A', 3, 12] as const
const [STOP_WAIT_MS, STOP_SETTLE_MS, POLL_MS, RECALL_WAIT_MS] = [5_000, 1_000, 100, 300] as const

const replies = (s: MoveStatus) => s.state === 'working' && s.mainAgent?.state !== 'done'
const turnOf = (s: MoveStatus) => s.turnStartedAt ?? s.stateStartedAt
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function holdsClaudeQueue(agent: string, read: TerminalInputRead): boolean | null {
  if (resolveNativeChatTranscriptAgent(agent) !== 'claude') {
    return false
  }
  const rows = read.tail ?? []
  const frames = rows.flatMap((row, i) => (COMPOSER_FRAME_LINE.test(row) ? [i] : []))
  const above = rows[(frames.at(-2) ?? 0) - 1]
  return above === undefined ? null : /^\s*⎿\s+Queued\b/.test(above)
}

export async function readyTerminalForChat(
  move: TerminalChatMove
): Promise<TerminalChatMoveResult> {
  const { conversationId, isCancelled } = move
  let ownKeys = 0
  let words = ''
  const current = (): MoveStatus | null => {
    const s = move.status()
    return s?.providerSession?.id === conversationId ? s : null
  }
  const look = async (closingAt?: number | null) => {
    const read = await move.read(closingAt)
    const input = readUnsentTerminalInput(read)
    const status = current()
    if (!read || !input || !status) {
      return null
    }
    words = input.words
    return { read, input, status, typed: (read.composer?.typed ?? 0) - ownKeys }
  }
  let agreed: { turn: number | null; draft: string | null; typed: number } = {
    turn: null,
    draft: null,
    typed: 0
  }
  const press = async (key: string): Promise<boolean> => {
    const now = current()
    if (!now || !replies(now) || turnOf(now) !== agreed.turn) {
      return false
    }
    ownKeys += 1
    await move.press(key)
    return true
  }
  let [stops, recalls] = [0, 0]
  while (!isCancelled()) {
    const seen = await look()
    if (!seen) {
      return { kind: 'unknown', words }
    }
    const { read, input, status, typed } = seen
    const turn = status.state === 'done' ? null : turnOf(status)
    const loss = replies(status) && !input.draft ? null : input.loss
    if (
      (turn !== null && turn !== agreed.turn) ||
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
      const isSettled = (now: MoveStatus | null) =>
        now?.state === status.state && turnOf(now) === turnOf(status) && !replies(now)
      const total = typed + ownKeys
      let claimedUntil: number | null = null
      const releaseHost = () => void move.read(null).catch(() => {})
      const holds = async (closes = false): Promise<boolean> => {
        const startedAt = Date.now()
        const again = await look(closes ? total : undefined).catch((err) => {
          if (closes) {
            releaseHost()
          }
          throw err
        })
        const ok =
          !isCancelled() &&
          again?.input.draft === input.draft &&
          again.typed === typed &&
          isSettled(again.status)
        if (closes) {
          claimedUntil = ok ? startedAt + TERMINAL_CLOSE_CLAIM_BUDGET_MS : null
          if (!ok && (!again || again.typed === typed)) {
            releaseHost()
          }
        }
        return ok
      }
      if (await holds()) {
        return {
          kind: 'ready',
          typed: total,
          holds,
          mayClose: () => isSettled(current()),
          claimHolds: () => claimedUntil === null || Date.now() < claimedUntil,
          release: () => {
            if (claimedUntil !== null) {
              claimedUntil = null
              releaseHost()
            }
          }
        }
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
