// Telling a person once that how bots work is theirs to change: a card for who already used workers or
// items when the choices came, else a sentence from the bot at the first of each. Kept per computer.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { BotWorkChoices } from './bot-work-choices'

export type BotWorkTopic = keyof BotWorkChoices
export const BOT_WORK_TOPICS = ['codeWork', 'questions'] as const satisfies readonly BotWorkTopic[]

/** `card`: owed the card. A list: the topics already told. Absent until the computer decides. */
export const BotWorkIntroSchema = lazyZodSchema(() =>
  z.union([z.literal('card'), z.array(z.enum(BOT_WORK_TOPICS))])
)
export type BotWorkIntro = z.infer<typeof BotWorkIntroSchema>

/** One person's computers together: whether the card is due, and what each must take over. A topic told
 *  on one is told on all; until a card is answered, all wait with their sentences. */
export function mergeBotWorkIntros<K>(hosts: ReadonlyMap<K, BotWorkIntro>): {
  card: boolean
  owed: Map<K, BotWorkIntro>
} {
  const states = [...hosts.values()]
  const told = BOT_WORK_TOPICS.filter((topic) =>
    states.some((state) => state !== 'card' && state.includes(topic))
  )
  const card = told.length === 0 && states.includes('card')
  const owed = new Map<K, BotWorkIntro>()
  for (const [host, state] of hosts) {
    if (
      card ? state !== 'card' : state === 'card' || told.some((topic) => !state.includes(topic))
    ) {
      owed.set(host, card ? 'card' : told)
    }
  }
  return { card, owed }
}

/** The computer whose settings the card opens: the first with a card and bots of its own, as one that
 *  only waits with the others (`owed`) may have none. */
export const botWorkCardComputer = <K>(
  hosts: ReadonlyMap<K, BotWorkIntro>,
  hasBots: (host: K) => boolean
): K | undefined => [...hosts].find(([host, state]) => state === 'card' && hasBots(host))?.[0]

const LINKS: Readonly<Record<BotWorkTopic, string>> = {
  codeWork: 'bot-settings:code-work',
  questions: 'bot-settings:questions'
}

/** The link a bot gives to one of the settings; the only targets `botWorkTopicOfLink` knows. */
export const botWorkSettingsLink = (topic: BotWorkTopic): string =>
  `[Bot settings](${LINKS[topic]})`

export const botWorkTopicOfLink = (target: string | null | undefined): BotWorkTopic | null =>
  BOT_WORK_TOPICS.find((topic) => LINKS[topic] === target) ?? null

/** `text` for a place where these links can't open: their words alone. Linear, as every message of a
 *  chat app passes here: no word of a label may hold another bracket. */
export const withoutBotWorkSettingsLinks = (text: string): string =>
  text.replace(/\[([^[\]]+)\]\(bot-settings:(?:code-work|questions)\)/g, '$1')
