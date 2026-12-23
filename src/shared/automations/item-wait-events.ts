// What an item keeps of an automation linked to it: its name and triggers when linked, and how it
// ended. The automation itself is deleted once it ends, so these are all the item can show later.
import type { Automation } from './automation-definition'
import type { AutomationRun } from './history/automation-run'
import { onceRunEnding } from '../automation-once'

/** One trigger as the label and Activity word it: where it listens, never its filters. */
export type ItemWaitTrigger = { source: string; event: string; subject?: string }

/** An automation as linked: kept on the `linked` event, next to its `automation:<id>` word. */
export type ItemWaitFacts = { id: string; name: string; on?: ItemWaitTrigger[] }

export type ItemWaitEnding =
  | { kind: 'event'; at: number; event?: { source: string; event: string } }
  | { kind: 'deadline'; at: number }
  | { kind: 'expired'; at: number }
  | { kind: 'cancelled'; at: number }

/** A `wait_ended` event's data: the automation, how it ended, and the chat its run woke. */
export type ItemWaitEnded = ItemWaitFacts & {
  ending: ItemWaitEnding
  chatId?: string
  runId?: string
}

export function itemWaitFacts(automation: Pick<Automation, 'id' | 'name' | 'on'>): ItemWaitFacts {
  const on = automation.on?.map((trigger) => ({
    source: trigger.source,
    event: trigger.event,
    ...('subject' in trigger && trigger.subject ? { subject: trigger.subject } : {})
  }))
  return { id: automation.id, name: automation.name, ...(on?.length ? { on } : {}) }
}

/** Whether a non-skipped run actually opened an agent or chat (never a pre-launch failure). */
function runLaunched(
  run: Pick<
    AutomationRun,
    | 'status'
    | 'launchedAt'
    | 'chatSessionId'
    | 'terminalSessionId'
    | 'terminalPaneKey'
    | 'notStarted'
  >
): boolean {
  if (run.notStarted === true) {
    return false
  }
  return (
    run.status === 'completed' ||
    run.status === 'dispatched' ||
    run.launchedAt !== undefined ||
    Boolean(run.chatSessionId || run.terminalSessionId || run.terminalPaneKey)
  )
}

/** How a wait whose one run launched ended, and the chat that run went to; null for any other. */
export function itemWaitEndedByRun(
  automation: Pick<Automation, 'id' | 'name' | 'on' | 'once'>,
  runs: readonly Pick<
    AutomationRun,
    | 'id'
    | 'trigger'
    | 'status'
    | 'scheduledFor'
    | 'event'
    | 'chatSessionId'
    | 'launchedAt'
    | 'terminalSessionId'
    | 'terminalPaneKey'
    | 'notStarted'
  >[]
): ItemWaitEnded | null {
  const run = runs.find(
    (entry) =>
      entry.trigger !== 'manual' && !entry.status.startsWith('skipped_') && runLaunched(entry)
  )
  const ending = run ? onceRunEnding(automation, run) : undefined
  if (!run || !ending) {
    return null
  }
  return {
    ...itemWaitFacts(automation),
    ending:
      ending.kind === 'event' && run.event
        ? {
            kind: 'event',
            at: ending.at,
            event: { source: run.event.source, event: run.event.event }
          }
        : ending,
    ...(run.chatSessionId ? { chatId: run.chatSessionId } : {}),
    runId: run.id
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

function triggersOf(value: unknown): ItemWaitTrigger[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.flatMap((trigger) => {
    if (
      !isRecord(trigger) ||
      typeof trigger.source !== 'string' ||
      typeof trigger.event !== 'string'
    ) {
      return []
    }
    const subject = optionalString(trigger.subject)
    return [{ source: trigger.source, event: trigger.event, ...(subject ? { subject } : {}) }]
  })
}

function factsOf(value: unknown): ItemWaitFacts | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') {
    return null
  }
  const on = triggersOf(value.on)
  return { id: value.id, name: value.name, ...(on ? { on } : {}) }
}

/** A `linked` event's automations; none from an older host, which kept only their ids. */
export function linkedWaitFacts(data: Record<string, unknown>): ItemWaitFacts[] {
  return Array.isArray(data.automations)
    ? data.automations.flatMap((entry) => {
        const facts = factsOf(entry)
        return facts ? [facts] : []
      })
    : []
}

/** The automations a `linked` event links, when it links nothing else and kept their facts. */
export function linkedWaitsOnly(data: Record<string, unknown>): ItemWaitFacts[] | null {
  const words = Array.isArray(data.links) ? data.links : []
  const automations = linkedWaitFacts(data)
  return words.length > 0 &&
    words.every((word) => automations.some((facts) => word === `automation:${facts.id}`))
    ? automations
    : null
}

function endingOf(value: unknown): ItemWaitEnding | null {
  if (!isRecord(value) || typeof value.at !== 'number') {
    return null
  }
  switch (value.kind) {
    case 'event': {
      const event = isRecord(value.event) ? value.event : null
      return typeof event?.source === 'string' && typeof event.event === 'string'
        ? { kind: 'event', at: value.at, event: { source: event.source, event: event.event } }
        : { kind: 'event', at: value.at }
    }
    case 'deadline':
    case 'expired':
    case 'cancelled':
      return { kind: value.kind, at: value.at }
    default:
      return null
  }
}

/** A `wait_ended` event's data, or null for one this build can't read. */
export function itemWaitEnded(data: Record<string, unknown>): ItemWaitEnded | null {
  const facts = factsOf(data)
  const ending = endingOf(data.ending)
  if (!facts || !ending) {
    return null
  }
  const chatId = optionalString(data.chatId)
  const runId = optionalString(data.runId)
  return { ...facts, ending, ...(chatId ? { chatId } : {}), ...(runId ? { runId } : {}) }
}
