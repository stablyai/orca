// How a bot works, as its owner chose: one default for every bot on the host and an exception per
// bot. The only place that reads either; texts that depend on them are in bot-work-choice-texts.ts.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const BOT_CODE_WORK = ['workers', 'self'] as const
export const BOT_QUESTIONS = ['needs-you', 'chat'] as const
export const BotCodeWorkSchema = lazyZodSchema(() => z.enum(BOT_CODE_WORK))
export const BotQuestionsSchema = lazyZodSchema(() => z.enum(BOT_QUESTIONS))

/** `codeWork`: who does repo code work. `questions`: where the bot asks its owner. */
export type BotWorkChoices = {
  codeWork: (typeof BOT_CODE_WORK)[number]
  questions: (typeof BOT_QUESTIONS)[number]
}

export const BotWorkChoicesSchema = lazyZodSchema(() =>
  z.object({ codeWork: BotCodeWorkSchema, questions: BotQuestionsSchema })
)

/** A change of either; null follows the host's default again. */
export const BotWorkChoicesEditSchema = lazyZodSchema(() =>
  z.object({
    codeWork: BotCodeWorkSchema.nullable().optional(),
    questions: BotQuestionsSchema.nullable().optional()
  })
)
export type BotWorkChoicesEdit = z.infer<typeof BotWorkChoicesEditSchema>

/** The settings' names where a person reads them. */
export const BOT_WORK_CHOICE_NAMES = {
  codeWork: 'Use worker agents',
  questions: 'Track tasks and questions'
} as const satisfies Record<keyof BotWorkChoices, string>

/** An owner reads this too, when their message waited in the queue or came with other mail. */
const ASK_AGAIN =
  "In chat it takes their own message in one of your own chats, sent while you're idle."
const NOTHING_CHANGED =
  'Nothing was changed: tell whoever asked, and leave SOUL.md and MEMORY.md as they are.'

/** What anyone else is told; a bot reads it, so it says what to tell them. */
export const BOT_WORK_CHOICES_REFUSAL = `Only your owner and teammates they shared you with can change "${BOT_WORK_CHOICE_NAMES.codeWork}" and "${BOT_WORK_CHOICE_NAMES.questions}", in Orca. ${ASK_AGAIN} ${NOTHING_CHANGED}`
export const BOT_WORK_DEFAULTS_REFUSAL = `Only your owner can change the default for all their bots, in Orca. ${ASK_AGAIN} ${NOTHING_CHANGED}`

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
