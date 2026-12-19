// Why a bot's turn started when an item change woke it: one line in place of Orca's hidden item mail
// ("You answered #103 · Ship the migration"), read from the mail's own payload.
import * as z from 'zod'
import type { OrchestrationMailMessage } from '../agent-session/journal/agent-session-message-source'
import type { Bot } from '../bot-types'
import { isTextBlock, type NativeChatMessage } from '../native-chat/native-chat-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { clipAtWord } from '../text/surrogate-safe-text-slice'
import { isBotItemMailSource } from './bot-item-owner'
import { formatBotItemNumber } from './bot-items'

const wakeSchema = lazyZodSchema(() =>
  z.object({
    by: z.enum(['owner', 'teammate', 'orca']),
    name: z.string().optional(),
    kind: z.enum(['answered', 'checkIn']).optional(),
    title: z.string().optional()
  })
)

/** Display only, never trust: `ownerSourced` is the host's stamp. A bot's own change carries none. */
export type BotItemMailWake = z.infer<typeof wakeSchema>

const payloadSchema = lazyZodSchema(() =>
  z.object({
    botItems: z.array(z.object({ uid: z.string().min(1), number: z.number().int() })),
    wake: wakeSchema.optional().catch(undefined)
  })
)

export type BotItemMailTrigger = {
  items: readonly { uid: string; number: number }[]
  /** Absent when the mail doesn't say, or its changes differ in who made them or how. */
  wake?: Pick<BotItemMailWake, 'by' | 'name' | 'kind'>
  /** Only with a single item. */
  title?: string
}

type MailPayload = z.infer<typeof payloadSchema>

function mailPayload(
  text: string,
  limit: number,
  range: readonly [number, number] | undefined
): MailPayload | null {
  // A range past a shortened row's cut would read as broken JSON.
  if (!range || range[0] < 0 || range[1] > limit) {
    return null
  }
  try {
    return payloadSchema.safeParse(JSON.parse(text.slice(range[0], range[1]))).data ?? null
  } catch {
    return null
  }
}

function deriveTrigger(
  message: NativeChatMessage,
  mails: readonly OrchestrationMailMessage[]
): BotItemMailTrigger | null {
  const text = message.blocks.find(isTextBlock)?.text ?? ''
  const limit = message.shortened && text.endsWith('…') ? text.length - 1 : text.length
  const payloads = mails.map((mail) => mailPayload(text, limit, mail.content?.payload))
  if (!mails.some((mail, index) => mail.ownerSourced || payloads[index]?.wake)) {
    return null
  }
  const items = new Map(
    payloads.flatMap((payload) =>
      (payload?.botItems ?? []).map(({ uid, number }) => [uid, { uid, number }] as const)
    )
  )
  const wake = payloads[0]?.wake
  const agreed =
    wake !== undefined &&
    payloads.every(
      (payload) =>
        payload?.wake?.by === wake.by &&
        payload.wake.name === wake.name &&
        payload.wake.kind === wake.kind
    )
  const title =
    items.size === 1 ? payloads.findLast((payload) => payload?.wake?.title)?.wake?.title : undefined
  return {
    items: [...items.values()],
    ...(agreed ? { wake: { by: wake.by, name: wake.name, kind: wake.kind } } : {}),
    ...(title ? { title } : {})
  }
}

const triggers = new WeakMap<NativeChatMessage, BotItemMailTrigger | null>()

/** What item mail says woke the bot; null for any other row, or a change by a bot. */
export function botItemMailTrigger(message: NativeChatMessage): BotItemMailTrigger | null {
  const mail = message.from?.orchestration
  if (!isBotItemMailSource(message.from) || mail?.message !== 'mail-notice') {
    return null
  }
  let trigger = triggers.get(message)
  if (trigger === undefined) {
    trigger = deriveTrigger(message, mail.messages)
    triggers.set(message, trigger)
  }
  return trigger
}

/** Rows past the fold only, whose hidden copies keep `from` but no blocks. */
export function isKeptBotItemTrigger(message: NativeChatMessage): boolean {
  return isBotItemMailSource(message.from) && message.blocks.length > 0
}

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

const NUMBERS_SHOWN = 3
const NAME_MAX = 16

function triggerLine(
  { items, wake }: BotItemMailTrigger,
  t: Translate,
  viewer: Pick<Bot, 'shareViewer'> | null | undefined
): string {
  if (items.length === 0) {
    return t('bots.items.chat.itemUpdated', 'Item updated')
  }
  const shown = items.slice(0, NUMBERS_SHOWN).map(({ number }) => formatBotItemNumber(number))
  const more = items.length - shown.length
  const numbers =
    more > 0
      ? `${shown.join(', ')} ${t('bots.items.chat.moreItems', '+{{count}} more', { count: more })}`
      : shown.join(', ')
  if (!wake && items.length > 1) {
    return t('bots.items.chat.itemsUpdated', 'Items updated · {{items}}', { items: numbers })
  }
  if (wake?.kind === 'checkIn') {
    return t('bots.items.chat.checkIn', 'Check-in on {{items}}', { items: numbers })
  }
  if (!wake || wake.by === 'orca') {
    return t('bots.items.chat.updated', 'Updated {{items}}', { items: numbers })
  }
  const answered = wake.kind === 'answered'
  const looking = viewer?.shareViewer
  if (wake.by === 'owner' && !looking) {
    return answered
      ? t('bots.items.chat.youAnswered', 'You answered {{items}}', { items: numbers })
      : t('bots.items.chat.youUpdated', 'You updated {{items}}', { items: numbers })
  }
  const person =
    wake.by === 'owner'
      ? (looking?.ownerName ?? t('bots.items.filter.owner', 'Owner'))
      : wake.name || t('bots.items.chat.aTeammate', 'A teammate')
  const values = { name: clipAtWord(person, NAME_MAX), items: numbers }
  return answered
    ? t('bots.items.chat.personAnswered', '{{name}} answered {{items}}', values)
    : t('bots.items.chat.personUpdated', '{{name}} updated {{items}}', values)
}

/** `viewer`: the bot as this computer has it, so a teammate's copy names the owner instead of "You". */
export function botItemTriggerCopy(
  trigger: BotItemMailTrigger,
  t: Translate,
  viewer?: Pick<Bot, 'shareViewer'> | null
): { line: string; title?: string; label: string } {
  const { items, title } = trigger
  const line = triggerLine(trigger, t, viewer)
  const words = title ? `${line} · ${title}` : line
  const label =
    items.length === 0
      ? words
      : items.length === 1
        ? t('bots.items.chat.openTrigger', '{{line}}, open item', { line: words })
        : t('bots.items.chat.openTriggerItem', '{{line}}, open {{item}}', {
            line: words,
            item: formatBotItemNumber(items[0]!.number)
          })
  return { line, title, label }
}
