import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_FAILURE_COPY, BotFailureError } from './bot-failure-copy'

export const BOT_HANDLE_MAX_LENGTH = 64

export const BotHandleSchema = lazyZodSchema(() =>
  z
    .string()
    .max(BOT_HANDLE_MAX_LENGTH, BOT_FAILURE_COPY.handleInvalid)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, BOT_FAILURE_COPY.handleInvalid)
)

type AddressedBot = { folder: string; handle?: string }
type HostedBot = AddressedBot & { id: string; hostId: string }

export function botHandle(bot: AddressedBot): string {
  return bot.handle ?? bot.folder
}

export function parseBotHandle(value: unknown): string {
  const parsed = BotHandleSchema.safeParse(value)
  if (!parsed.success) {
    throw new BotFailureError('handleInvalid')
  }
  return parsed.data
}

/** Validate writes before the tolerant stored-record reader can discard an invalid handle. */
export function assertBotHandleFree(bots: readonly HostedBot[], bot: HostedBot): void {
  if (bot.handle !== undefined) {
    parseBotHandle(bot.handle)
  }
  const handle = botHandle(bot)
  if (
    bots.some(
      (other) => other.hostId === bot.hostId && other.id !== bot.id && botHandle(other) === handle
    )
  ) {
    throw new BotFailureError('handleTaken', { handle })
  }
}
