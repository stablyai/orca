// Moving a bot to another computer: the move as each side's bot record keeps it, the steps it may
// take, and what the old bot still does. The source's bot becomes `<name> (old)`, which only answers
// questions; the target's new bot takes work only once its package is unpacked. Never both.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { quotePosixDoubleQuotedUnlessPlain } from '../shell/launch/shell-argument-quoting'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'

export const BOT_MOVE_ROLES = ['old', 'moving'] as const
export type BotMoveRole = (typeof BOT_MOVE_ROLES)[number]

/** Where the new bot's side stands: discussing a channel, the owner confirmed one, a package waits. */
export const BOT_MOVE_STEPS = ['channel', 'carry', 'package'] as const
export type BotMoveStep = (typeof BOT_MOVE_STEPS)[number]

export const BOT_MOVE_REMINDER_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

export const BotMoveSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    role: z.enum(BOT_MOVE_ROLES),
    /** The other computer, as this one names it. A move always goes to a server this computer pairs
     *  to, so on the old side it is that server (mailed with `--on`). */
    peer: z.string().min(1).max(200),
    /** The bot on the other computer: the new bot's name on the old side, the old bot's on the new. */
    peerBot: z.string().min(1).max(200),
    startedAt: z.number(),
    /** The new bot only. */
    step: z.enum(BOT_MOVE_STEPS).optional(),
    /** The channel the owner confirmed, in the new bot's words. */
    channel: z.string().max(500).optional(),
    /** The old bot only: what Cancel puts back. */
    before: z.object({ name: z.string().min(1).max(200), paused: z.boolean() }).optional(),
    /** The old bot only: its package went out. */
    packedAt: z.number().optional(),
    /** The old bot only: the last question it took, and the last reminder to delete it. */
    lastQuestionAt: z.number().optional(),
    remindedAt: z.number().optional(),
    /** The owner said keep it: no more reminders. */
    keep: z.literal(true).optional()
  })
)

export type BotMove = z.infer<typeof BotMoveSchema>

export const BOT_MOVE_OLD_SUFFIX = ' (old)'

/** `<name> (old)`, cut so it fits the name limit. */
export function oldBotName(name: string, maxLength: number): string {
  return `${sliceAtCodeUnitLimit(name, maxLength - BOT_MOVE_OLD_SUFFIX.length).trimEnd()}${BOT_MOVE_OLD_SUFFIX}`
}

export type BotMoveEvent =
  | {
      kind: 'start'
      id: string
      peer: string
      peerBot: string
      name: string
      paused: boolean
      at: number
    }
  | { kind: 'created'; id: string; peer: string; peerBot: string; at: number }
  | { kind: 'channel-confirmed'; channel: string }
  | { kind: 'packed'; at: number }
  | { kind: 'package-offered' }
  | { kind: 'unpack-failed' }
  | { kind: 'unpacked' }
  | { kind: 'cancelled' }
  | { kind: 'question'; at: number }
  | { kind: 'reminded'; at: number }
  | { kind: 'keep' }

export class BotMoveStateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BotMoveStateError'
  }
}

/** The move after `event`; undefined once the bot is no longer moving. Throws on a step out of order,
 *  and on a move the bot record couldn't keep (it reads such a move as none, and the bot would work). */
export function nextBotMove(move: BotMove | undefined, event: BotMoveEvent): BotMove | undefined {
  const next = stepBotMove(move, event)
  if (next) {
    assertBotMoveFits(next)
  }
  return next
}

/** A move the bot record couldn't keep is refused when written, not dropped on the next load. */
export function assertBotMoveFits(move: BotMove): void {
  if (!BotMoveSchema.safeParse(move).success) {
    throw new BotMoveStateError('That move doesn’t fit the bot record.')
  }
}

function stepBotMove(move: BotMove | undefined, event: BotMoveEvent): BotMove | undefined {
  const refuse = (why: string): never => {
    throw new BotMoveStateError(why)
  }
  switch (event.kind) {
    case 'start':
      return move
        ? refuse('This bot is already in a move.')
        : {
            id: event.id,
            role: 'old',
            peer: event.peer,
            peerBot: event.peerBot,
            startedAt: event.at,
            before: { name: event.name, paused: event.paused }
          }
    case 'created':
      return move
        ? refuse('This bot is already in a move.')
        : {
            id: event.id,
            role: 'moving',
            peer: event.peer,
            peerBot: event.peerBot,
            startedAt: event.at,
            step: 'channel'
          }
    case 'channel-confirmed':
      return move?.role === 'moving' && move.step !== 'package'
        ? { ...move, step: 'carry', channel: event.channel }
        : refuse('Only a new bot that has no package yet takes a channel.')
    case 'packed':
      return move?.role === 'old'
        ? { ...move, packedAt: event.at }
        : refuse('Only the old bot packs.')
    case 'package-offered':
      return move?.role === 'moving' && move.step === 'carry'
        ? { ...move, step: 'package' }
        : refuse('The owner confirms a channel before the package is sent.')
    case 'unpack-failed':
      return move?.role === 'moving' && move.step === 'package'
        ? move
        : refuse('There is no package to unpack.')
    case 'unpacked':
      return move?.role === 'moving' && move.step === 'package'
        ? undefined
        : refuse('There is no package to unpack.')
    case 'cancelled':
      // The old bot goes back to work only once its new bot is gone, which the caller makes sure of.
      return move?.role === 'old' ? undefined : refuse('Only the old bot’s side cancels a move.')
    case 'question':
      return move?.role === 'old' ? { ...move, lastQuestionAt: event.at } : move
    case 'reminded':
      return move?.role === 'old' ? { ...move, remindedAt: event.at } : refuse('Not an old bot.')
    case 'keep':
      return move?.role === 'old' ? { ...move, keep: true } : refuse('Not an old bot.')
  }
}

/** Whether the bot takes work: no move under way, or not paused. A moving bot and an old bot never do. */
export function botTakesWork(bot: { paused: boolean; move?: BotMove }): boolean {
  return !bot.paused && !bot.move
}

/** When the owner should next hear about the old bot: 7 days after its last question (or the move),
 *  then every 7 days after each reminder; null when kept or not an old bot. */
export function oldBotReminderDue(move: BotMove | undefined, now: number): boolean {
  if (move?.role !== 'old' || move.keep || move.packedAt === undefined) {
    return false
  }
  const quietSince = Math.max(move.lastQuestionAt ?? 0, move.packedAt, move.remindedAt ?? 0)
  return now - quietSince >= BOT_MOVE_REMINDER_DAYS * DAY_MS
}

/** Who may still mail a bot in a move: the bot on the other side, with a question, and for the old
 *  bot also its owner's own agents. Everyone else is told where the bot went. */
export function botMoveMailAllowed(
  move: BotMove,
  mail: { type: string | undefined; senderBotId: string | null; pairedSenderBot: string | null }
): boolean {
  if (mail.type !== 'question') {
    return false
  }
  if (mail.pairedSenderBot !== null) {
    return mail.pairedSenderBot === move.peerBot
  }
  // The new bot takes no mail but the old bot's until its package is in.
  return move.role === 'old' && mail.senderBotId === null
}

export function botMovedRefusalText(name: string, move: BotMove): string {
  return move.role === 'old'
    ? `${name} moved to ${move.peer} and only answers questions there about the move; send it to ${move.peerBot} with --on ${quotePosixDoubleQuotedUnlessPlain(move.peer)}.`
    : `${name} is still moving here from ${move.peer} and takes no mail yet; try again once its move is done.`
}
