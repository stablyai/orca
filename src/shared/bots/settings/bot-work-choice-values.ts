// Pure constants, types and string helpers for bot work choices without loading Zod schemas.

export const BOT_CODE_WORK = ['workers', 'self'] as const
export const BOT_QUESTIONS = ['needs-you', 'chat'] as const

/** `codeWork`: who does repo code work. `questions`: where the bot asks its owner. */
export type BotWorkChoices = {
  codeWork: (typeof BOT_CODE_WORK)[number]
  questions: (typeof BOT_QUESTIONS)[number]
}

export type BotWorkTopic = keyof BotWorkChoices
export const BOT_WORK_TOPICS = ['codeWork', 'questions'] as const satisfies readonly BotWorkTopic[]

/** The settings' names where a person reads them. */
export const BOT_WORK_CHOICE_NAMES = {
  codeWork: 'Use worker agents',
  questions: 'Track tasks and questions'
} as const satisfies Record<keyof BotWorkChoices, string>

const NOTHING_CHANGED =
  'In a chat it takes a turn of only their own messages; Settings in Orca always works. Nothing was changed: tell whoever asked, and leave SOUL.md and MEMORY.md as they are.'

/** What anyone else is told; a bot reads it, so it says what to tell them. */
export const BOT_WORK_CHOICES_REFUSAL = `Only your owner and teammates they shared you with can change "${BOT_WORK_CHOICE_NAMES.codeWork}" and "${BOT_WORK_CHOICE_NAMES.questions}", in Orca. ${NOTHING_CHANGED}`
export const BOT_WORK_DEFAULTS_REFUSAL = `Only your owner can change the default for all their bots, in Orca. ${NOTHING_CHANGED}`

export type BotWorkChoiceDefaults = {
  botCodeWork?: BotWorkChoices['codeWork']
  botQuestions?: BotWorkChoices['questions']
}

const oneOf = <T extends string>(values: readonly T[], ...picks: (T | undefined)[]): T =>
  picks.find((pick) => pick !== undefined && values.includes(pick)) ?? values[0]!

/** The bot's own choice, else the host's default, else today's way (each list's first value). */
export function botWorkChoices(
  bot: { codeWork?: BotWorkChoices['codeWork']; questions?: BotWorkChoices['questions'] } | null,
  settings: BotWorkChoiceDefaults | null | undefined
): BotWorkChoices {
  return {
    codeWork: oneOf(BOT_CODE_WORK, bot?.codeWork, settings?.botCodeWork),
    questions: oneOf(BOT_QUESTIONS, bot?.questions, settings?.botQuestions)
  }
}

/** How a bot works when nobody chose. */
export const BOT_WORK_CHOICE_DEFAULTS = botWorkChoices(null, null)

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
