// What Orca records about a bot automation run on the message it sends, so a chat draws the run as
// the automation's own row, never as the owner's message. Host-written; a client never sends it.
import * as z from 'zod'
import type { AutomationRunEvent } from '../automation-event-triggers'
import type { WaitEnding } from '../automation-once'
import type { BotAutomationFacts } from '../bots/bot-automation-rows'
import type { AutomationRunTrigger } from './history/automation-run'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Who the event's person was to the bot when the run was delivered; never recomputed later. */
export type AutomationRunEventAsker = 'owner' | 'member' | 'other'

/** Orca's record of the event, from the same event the sent text was composed from. */
export type AutomationRunMessageEvent = {
  source: AutomationRunEvent['source']
  event: string
  occurredAt: number
  place?: string
  url?: string
  actor?: string
  /** Run now reused the automation's latest event. */
  replayed?: true
  /** Exactly what was quoted to the bot. */
  text?: string
  /** The event's text was longer than what was quoted. */
  textShortened?: true
  asker?: AutomationRunEventAsker
  webhook?: { hookId: string; callId: string; sample?: true; firstCall?: true }
}

/** Where a run's final result was explicitly sent, recorded when the run starts so the result post
 *  and the DM mirror never decide separately. Only the owner DM of a Feishu/Lark app is a target. */
export type AutomationRunResultTarget = { kind: 'feishu-owner-dm' }

export type AutomationRunMessage = {
  runId: string
  /** As saved when it ran: a wait is deleted after, and a recurring one may be edited. */
  automation: BotAutomationFacts
  trigger: AutomationRunTrigger
  /** When a scheduled run was due; the message's own time is when it ran. */
  scheduledFor?: number
  /** A wait's run: how the wait ended, matching its Wait over card. */
  wait?: WaitEnding
  /** A wait its chat's thread made: the run's answer goes to that thread (chat.toConversation). */
  toConversation?: true
  event?: AutomationRunMessageEvent
  /** UTF-16 length of the saved prompt at the head of the sent text. */
  instructionsLength: number
  /** A teammate's automation: whom its run acts for (their account id); absent is the owner. Older
   *  hosts drop it and read the run as the owner's. */
  home?: string
  /** Set when the automation's results were explicitly sent to Feishu: this run's result is posted by
   *  the result path alone, and the DM mirror leaves that turn to it. Older hosts drop it, which
   *  keeps the old behavior for runs they recorded. */
  resultTarget?: AutomationRunResultTarget
}

const finite = lazyZodSchema(() => z.number().finite())
const optionalText = lazyZodSchema(() => z.string().optional())

const WaitEndingSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('event'), at: finite, actor: optionalText }),
    z.object({ kind: z.literal('deadline'), at: finite }),
    z.object({ kind: z.literal('expired'), at: finite })
  ])
)

// Every source, so a new one fails to compile until it's read here too.
const EVENT_SOURCES: Record<AutomationRunEvent['source'], true> = {
  slack: true,
  github: true,
  linear: true,
  webhook: true,
  gmail: true,
  calendar: true
}

const EventSourceSchema = lazyZodSchema(() =>
  z.custom<AutomationRunEvent['source']>(
    (value) => typeof value === 'string' && Object.hasOwn(EVENT_SOURCES, value)
  )
)

// The facts cards read (id, name) are checked; the rest of the snapshot rides along as saved.
const AutomationFactsSchema = lazyZodSchema(() =>
  z.custom<BotAutomationFacts>(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      'id' in value &&
      typeof value.id === 'string' &&
      value.id.length > 0 &&
      'name' in value &&
      typeof value.name === 'string'
  )
)

const EventSchema = lazyZodSchema(() =>
  z.object({
    source: EventSourceSchema,
    event: z.string().min(1),
    occurredAt: finite,
    place: optionalText,
    url: optionalText,
    actor: optionalText,
    replayed: z.literal(true).optional(),
    text: optionalText,
    textShortened: z.literal(true).optional(),
    asker: z.enum(['owner', 'member', 'other']).optional(),
    webhook: z
      .object({
        hookId: z.string(),
        callId: z.string(),
        sample: z.literal(true).optional(),
        firstCall: z.literal(true).optional()
      })
      .optional()
  })
)

export const AutomationRunMessageSchema = lazyZodSchema(() =>
  z.object({
    runId: z.string().min(1),
    automation: AutomationFactsSchema,
    trigger: z.enum(['scheduled', 'event', 'manual']),
    scheduledFor: finite.optional(),
    wait: WaitEndingSchema.optional(),
    toConversation: z.literal(true).optional(),
    event: EventSchema.optional(),
    instructionsLength: z.number().int().nonnegative(),
    home: z.string().min(1).max(128).optional(),
    // A malformed marker is dropped rather than the whole run: older hosts never wrote it.
    resultTarget: z
      .object({ kind: z.literal('feishu-owner-dm') })
      .optional()
      .catch(undefined)
  })
)

/** The run a message records, read from a host of any version; anything malformed is no run. */
export function readAutomationRunMessage(value: unknown): AutomationRunMessage | undefined {
  const parsed = AutomationRunMessageSchema.safeParse(value)
  if (!parsed.success) {
    return undefined
  }
  const run: AutomationRunMessage = parsed.data
  return run
}

/** The saved prompt the sent text starts with. */
export function automationRunInstructions(text: string, run: AutomationRunMessage): string {
  return text.slice(0, run.instructionsLength)
}

/** A run's Wait over card says what the run row already does: same automation, same ending. Expiry
 *  runs nothing, and a run with no ending (Run now) never stands for a card. */
export function automationRunCoversWaitEnded(
  run: { automation: { id: string }; wait?: WaitEnding },
  card: { automation: { id: string }; ending: WaitEnding }
): boolean {
  return (
    card.ending.kind !== 'expired' &&
    run.wait !== undefined &&
    run.automation.id === card.automation.id &&
    run.wait.kind === card.ending.kind &&
    run.wait.at === card.ending.at
  )
}
