import * as z from 'zod'
import type { Bot } from '../../bot-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  BotAgentSetupSchema,
  botHomeSwitchKey,
  sameBotAgentSetup,
  type BotAgentSetup
} from './bot-agent-setup'

export const BotSharedPrimary = lazyZodSchema(() =>
  z
    .object({
      setup: BotAgentSetupSchema.nullable(),
      bots: z
        .array(
          z.object({ id: z.string().min(1), expected: z.string(), follow: z.boolean() }).strict()
        )
        .min(1),
      preview: z.boolean()
    })
    .strict()
)
export type SharedPrimaryEdit = z.infer<typeof BotSharedPrimary>

export function sharedPrimaryFollowers(
  bots: readonly Bot[],
  includeOverrides = false
): Set<string> {
  const active = bots.some((bot) => !bot.deleting && bot.beforeSharedPrimary)
  return new Set(
    bots
      .filter((bot) => !bot.deleting)
      .filter((bot) => includeOverrides || bot.beforeSharedPrimary || (!active && !bot.launch))
      .map((bot) => bot.id)
  )
}

export function sharedPrimaryEdit(
  bots: readonly Bot[],
  setup: BotAgentSetup | null,
  selected: ReadonlySet<string>,
  preview = false
): SharedPrimaryEdit {
  return {
    setup: setup && { agent: setup.agent, launch: setup.launch },
    bots: bots
      .filter((bot) => !bot.deleting)
      .map((bot) => ({
        id: bot.id,
        expected: botHomeSwitchKey(bot, bot.beforeSharedPrimary ? 'shared' : 'own'),
        follow: setup !== null && selected.has(bot.id)
      })),
    preview
  }
}

export function primaryChanges(bots: readonly Bot[], edit: SharedPrimaryEdit) {
  const current = new Map(bots.map((bot) => [bot.id, bot]))
  const changed: { bot: Bot; setup: BotAgentSetup; follow: boolean }[] = []
  for (const { id, expected, follow } of edit.bots) {
    const bot = current.get(id)
    if (bot?.deleting) {
      continue
    }
    if (!bot || expected !== botHomeSwitchKey(bot, bot.beforeSharedPrimary ? 'shared' : 'own')) {
      return null
    }
    current.delete(id)
    const setup = follow ? edit.setup : bot.beforeSharedPrimary
    if (setup && (follow !== Boolean(bot.beforeSharedPrimary) || !sameBotAgentSetup(bot, setup))) {
      changed.push({ bot, setup, follow })
    }
  }
  return [...current.values()].some((bot) => !bot.deleting) ? null : changed
}
