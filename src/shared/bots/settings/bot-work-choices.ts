// How a bot works, as its owner chose: one default for every bot on the host and an exception per
// bot. The only place that reads either; texts that depend on them are in bot-work-choice-texts.ts.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BOT_CODE_WORK, BOT_QUESTIONS } from './bot-work-choice-values'

export {
  BOT_CODE_WORK,
  BOT_QUESTIONS,
  BOT_WORK_CHOICE_DEFAULTS,
  BOT_WORK_CHOICE_NAMES,
  BOT_WORK_CHOICES_REFUSAL,
  BOT_WORK_DEFAULTS_REFUSAL,
  botWorkChoices,
  type BotWorkChoiceDefaults,
  type BotWorkChoices
} from './bot-work-choice-values'

export const BotCodeWorkSchema = lazyZodSchema(() => z.enum(BOT_CODE_WORK))
export const BotQuestionsSchema = lazyZodSchema(() => z.enum(BOT_QUESTIONS))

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
