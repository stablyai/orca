import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '../agent-status/lifecycle/agent-lead-status-fold'
import { threadDoneAfterMs } from './thread-inactivity'

/** What makes a thread the same one, whichever pane shows it. */
export type ThreadIdentity = {
  workspace: string
  agent: string
  chat?: string
  provider?: string
  /** As the thread's own host names it. Stands in for the session until the agent reports one. */
  pane: string
}

/** The person's last choice, on the host's clock. */
export type ThreadChoice = {
  state: 'open' | 'done' | 'deleted'
  at: number
  /** The newest turn it covers. A later turn ends it. */
  turn?: number
  /** When it was marked done, where an undo later put that back. */
  doneAt?: number
  /** Set when the person took Done back, for the thread to list where it came back. */
  returnedAt?: number
}

export type ThreadRecord = ThreadIdentity & {
  choice?: ThreadChoice
  /** When a person opened it again after a delete, which no older delete undoes. */
  reopenedAt?: number
  /** How it last looked: saved when its tab closes, and when the person chooses for it while it is open. */
  last?: {
    title: string
    at: number
    turn?: number
    /** Saved while a turn ran, so its time is only when that began. */
    midTurn?: true
  }
}

export type ThreadRecords = Readonly<Record<string, ThreadRecord>>

/** For threads and bare deletes each: a new delete must not push out an older thread. */
const MAX_RECORDS = 300

export function threadKey({ workspace, agent, chat, provider, pane }: ThreadIdentity): string {
  return JSON.stringify([
    workspace,
    ...(chat ? ['chat', chat] : ['terminal', agent, provider || pane])
  ])
}

/** The workspace a thread's id names; undefined for a text that is no id. */
export function threadWorkspace(id: string): string | undefined {
  try {
    const parts: unknown = JSON.parse(id)
    return Array.isArray(parts) && typeof parts[0] === 'string' ? parts[0] : undefined
  } catch {
    return undefined
  }
}

type TurnClock = Pick<
  AgentStatusEntry,
  'state' | 'stateStartedAt' | 'turnStartedAt' | 'commandOnly' | 'mainAgent'
>

/** When the newest request turn began. A conversation command or background child work opens none. */
export function threadTurn(entry: TurnClock | undefined): number | undefined {
  if (!entry || entry.turnStartedAt !== undefined) {
    return entry?.turnStartedAt
  }
  return entry.state === 'working' && !entry.commandOnly && !isAgentStatusHeldOpenByChildWork(entry)
    ? ((entry.mainAgent?.state === 'working' ? entry.mainAgent.stateStartedAt : undefined) ??
        entry.stateStartedAt)
    : undefined
}

export function choiceHolds(
  choice: ThreadChoice | undefined,
  turn: number | undefined
): choice is ThreadChoice {
  return !!choice && !(turn !== undefined && turn > (choice.turn || choice.at))
}

/** A window dates a turn that it reads from the terminal itself, a little after the host. */
export const SAME_TURN_MS = 5000

/** Whether a choice of another computer still counts here: it covers every turn that began before it. */
export function choiceStands(
  choice: ThreadChoice | undefined,
  turn: number | undefined
): choice is ThreadChoice {
  return !!choice && (turn === undefined || turn <= Math.max(choice.turn ?? 0, choice.at))
}

/** A session is reported late, and a tab can move. */
function sameThread(record: ThreadIdentity, thread: ThreadIdentity): boolean {
  return (
    record.pane === thread.pane &&
    record.agent === thread.agent &&
    (!record.provider || record.provider === thread.provider)
  )
}

const panes = new WeakMap<ThreadRecords, Map<string, ThreadRecord[]>>()

function recordsInPane(records: ThreadRecords, pane: string): readonly ThreadRecord[] {
  let byPane = panes.get(records)
  if (!byPane) {
    byPane = Map.groupBy(Object.values(records), (record) => record.pane)
    panes.set(records, byPane)
  }
  return byPane.get(pane) ?? []
}

/** When the person or the agent last did something with it. */
export const threadStamp = ({ choice, last }: ThreadRecord): number =>
  Math.max(choice?.at ?? 0, last?.at ?? 0)

export function findThreadRecord(
  records: ThreadRecords,
  thread: ThreadIdentity
): ThreadRecord | undefined {
  const own = Object.hasOwn(records, threadKey(thread)) ? records[threadKey(thread)] : undefined
  return recordsInPane(records, thread.pane)
    .filter((record) => sameThread(record, thread))
    .reduce(
      (best, record) => (best && threadStamp(best) >= threadStamp(record) ? best : record),
      own
    )
}

/** Opened again, but nothing was said since: it still looks as it last did. */
export function lastLook(
  record: ThreadRecord | undefined,
  row: TurnClock & Pick<AgentStatusEntry, 'prompt' | 'personSentAt'>
): ThreadRecord['last'] {
  const last = record?.last
  if (!last || last.midTurn || row.prompt) {
    return undefined
  }
  // After a restart of the server some agents report neither prompt nor turn, only the person's message.
  const newTurn = (threadTurn(row) ?? 0) > (last.turn ?? last.at)
  return newTurn || (row.personSentAt ?? 0) > last.at ? undefined : last
}

const isBareDelete = ({ choice, last }: ThreadRecord): boolean =>
  choice?.state === 'deleted' && !last

/**
 * Saves a record under its final key, in place of the ones its pane had before. A snoozed one is never dropped.
 * `floor`: the time of the newest one that was.
 */
export function putThreadRecord(
  records: ThreadRecords,
  record: ThreadRecord,
  isSnoozed: (record: ThreadRecord) => boolean
): { records: ThreadRecords; floor?: number } {
  const ownKey = threadKey(record)
  const others = Object.entries(records)
    .filter(([key, old]) => key !== ownKey && !sameThread(old, record))
    .sort(([, a], [, b]) => threadStamp(b) - threadStamp(a))
  const dropped = [true, false].flatMap((bare) =>
    others
      .filter(([, old]) => isBareDelete(old) === bare)
      .slice(isBareDelete(record) === bare ? MAX_RECORDS - 1 : MAX_RECORDS)
      .filter(([, old]) => !isSnoozed(old))
  )
  return {
    records: Object.fromEntries([
      [ownKey, record],
      ...others.filter((entry) => !dropped.includes(entry))
    ]),
    ...(dropped.length > 0
      ? { floor: Math.max(...dropped.map(([, old]) => threadStamp(old))) }
      : {})
  }
}

/** A closed thread nobody touched for `doneAfterMs` counts as done. */
export function closedThreadDoneAt(
  { choice, last }: ThreadRecord,
  now: number,
  returnedAt = 0,
  doneAfterMs = threadDoneAfterMs(null)
): number | undefined {
  const held = choiceHolds(choice, last?.turn) ? choice : undefined
  if (held?.state === 'done') {
    return held.doneAt ?? held.at
  }
  const settledAt = Math.max(last?.at ?? 0, held?.at ?? 0, returnedAt) + doneAfterMs
  return now >= settledAt ? settledAt : undefined
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isClock = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
const optional = (value: unknown, valid: (value: unknown) => boolean): boolean =>
  value === undefined || valid(value)

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isThreadRecord(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  const { workspace, agent, pane, chat, provider, choice, reopenedAt, last } = value
  return (
    [workspace, agent, pane].every((text) => isText(text) && text) &&
    [chat, provider].every((text) => optional(text, isText)) &&
    optional(reopenedAt, isClock) &&
    optional(
      choice,
      (saved) =>
        isRecord(saved) &&
        ['open', 'done', 'deleted'].some((state) => state === saved.state) &&
        isClock(saved.at) &&
        optional(saved.turn, isClock) &&
        optional(saved.doneAt, isClock) &&
        optional(saved.returnedAt, isClock)
    ) &&
    optional(
      last,
      (saved) =>
        isRecord(saved) && isText(saved.title) && isClock(saved.at) && optional(saved.turn, isClock)
    )
  )
}

/** One damaged record must not cost the others. */
export function parseThreadRecords(saved: unknown): ThreadRecords {
  if (!isRecord(saved)) {
    return {}
  }
  const kept = Object.entries(saved).filter(([, value]) => isThreadRecord(value))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isThreadRecord checked every field of each value.
  return Object.fromEntries(kept) as ThreadRecords
}
