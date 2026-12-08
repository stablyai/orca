// Local Orca lifecycle automation rules: matched on this host's own Orca runtime, so they never
// require Orca Cloud sign-in or external connectors and are never sent to Orca Cloud.
import { BOT_ITEM_STATUSES, type BotItemStatus } from './bots/bot-items'

export const ORCA_EVENT_SOURCE = 'orca' as const
export type OrcaEventSource = typeof ORCA_EVENT_SOURCE

export const ORCA_EVENT_KINDS = ['item_closed', 'item_status_changed', 'worker_settled'] as const
export type OrcaEventKind = (typeof ORCA_EVENT_KINDS)[number]

export const ORCA_ITEM_CLOSED_STATUSES = ['done', 'canceled'] as const
export type OrcaItemClosedStatus = (typeof ORCA_ITEM_CLOSED_STATUSES)[number]

export const ORCA_WORKER_OUTCOMES = ['succeeded', 'failed', 'stopped'] as const
export type OrcaWorkerOutcome = (typeof ORCA_WORKER_OUTCOMES)[number]

const MAX_FILTER_LENGTH = 200
const DISPATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/

const ITEM_STATUS_CLI_NAMES: Record<BotItemStatus, string> = {
  planned: 'planned',
  working: 'in-progress',
  waiting: 'waiting',
  needs_you: 'needs-you',
  done: 'done',
  canceled: 'canceled'
}

const ITEM_STATUS_ALIASES = new Map<string, BotItemStatus>([
  ['planned', 'planned'],
  ['in-progress', 'working'],
  ['in_progress', 'working'],
  ['working', 'working'],
  ['waiting', 'waiting'],
  ['needs-you', 'needs_you'],
  ['needs_you', 'needs_you'],
  ['done', 'done'],
  ['canceled', 'canceled'],
  ['cancelled', 'canceled']
])

/** Canonical CLI spelling of a bot item status (`in-progress`, `needs-you`, `canceled`). */
export function orcaItemStatusCliName(status: BotItemStatus): string {
  return ITEM_STATUS_CLI_NAMES[status]
}

/** Parses a CLI or stored item status (case-insensitive, accepting `cancelled` and `in_progress`). */
export function parseOrcaItemStatus(raw: string): BotItemStatus | null {
  return ITEM_STATUS_ALIASES.get(raw.trim().toLowerCase()) ?? null
}

/** Parses a worker settlement outcome (case-insensitive). */
export function parseOrcaWorkerOutcome(raw: string): OrcaWorkerOutcome | null {
  const normalized = raw.trim().toLowerCase()
  return ORCA_WORKER_OUTCOMES.find((outcome) => outcome === normalized) ?? null
}

export function isOrcaItemClosedStatus(status: BotItemStatus): status is OrcaItemClosedStatus {
  return status === 'done' || status === 'canceled'
}

export function isValidOrcaDispatchId(value: string): boolean {
  return DISPATCH_ID_PATTERN.test(value)
}

/** A local Orca lifecycle rule, matched in this host's runtime without Orca Cloud. */
export type AutomationOrcaTrigger =
  | {
      id: string
      source: 'orca'
      event: 'item_closed'
      /** Positive item number; absent matches any closed item. */
      item?: number
      /** Owning bot name (matched case-insensitively); absent matches any bot. */
      bot?: string
      /** Specific closed status (`done` or `canceled`); absent matches either. */
      status?: OrcaItemClosedStatus
    }
  | {
      id: string
      source: 'orca'
      event: 'item_status_changed'
      /** Positive item number; absent matches any item. */
      item?: number
      /** Owning bot name (matched case-insensitively); absent matches any bot. */
      bot?: string
      /** Target status after transition; absent matches any status transition. */
      status?: BotItemStatus
    }
  | {
      id: string
      source: 'orca'
      event: 'worker_settled'
      /** Specific dispatch ID (e.g. `ctx_...`); absent matches any dispatch. */
      dispatch?: string
      /** Linked item number (positive integer); absent matches any worker. */
      item?: number
      /** Settlement outcome (`succeeded`, `failed`, or `stopped`); absent matches any outcome. */
      outcome?: OrcaWorkerOutcome
    }

/** What Orca knows directly about an internal item or worker lifecycle event. */
export type AutomationRunOrcaEvent =
  | {
      kind: 'item'
      itemNumber: number
      itemUid: string
      title: string
      botId: string
      botName: string
      fromStatus?: BotItemStatus
      toStatus: BotItemStatus
      closeNote?: string
      chatId?: string
      chatTitle?: string
    }
  | {
      kind: 'worker'
      dispatchId: string
      taskId: string
      outcome: OrcaWorkerOutcome
      title?: string
      agent?: string
      itemNumbers?: readonly number[]
      reason?: string
      worktreeId?: string
    }

export function isOrcaTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: OrcaEventSource }> {
  return trigger.source === ORCA_EVENT_SOURCE
}

export function assertOrcaTrigger(trigger: AutomationOrcaTrigger): void {
  if (
    trigger.item !== undefined &&
    (!Number.isInteger(trigger.item) || trigger.item <= 0 || !Number.isSafeInteger(trigger.item))
  ) {
    throw new Error(`The orca.${trigger.event} trigger's item= must be a positive integer.`)
  }
  if (trigger.event === 'worker_settled') {
    if (trigger.dispatch !== undefined && !isValidOrcaDispatchId(trigger.dispatch)) {
      throw new Error(`The orca.worker_settled trigger's dispatch= is invalid.`)
    }
    if (trigger.outcome !== undefined && !ORCA_WORKER_OUTCOMES.includes(trigger.outcome)) {
      throw new Error(
        `The orca.worker_settled trigger's outcome= must be one of ${ORCA_WORKER_OUTCOMES.join(', ')}.`
      )
    }
    return
  }
  if (
    trigger.bot !== undefined &&
    (trigger.bot.trim().length === 0 || trigger.bot.length > MAX_FILTER_LENGTH)
  ) {
    throw new Error(
      `The orca.${trigger.event} trigger's bot= must be 1 to ${MAX_FILTER_LENGTH} characters.`
    )
  }
  if (trigger.status !== undefined) {
    if (trigger.event === 'item_closed' && !isOrcaItemClosedStatus(trigger.status)) {
      throw new Error(`The orca.item_closed trigger's status= must be done or canceled.`)
    }
    if (trigger.event === 'item_status_changed' && !BOT_ITEM_STATUSES.includes(trigger.status)) {
      throw new Error(`The orca.item_status_changed trigger's status= is invalid.`)
    }
  }
}
