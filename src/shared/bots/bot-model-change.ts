// A bot's model and effort, moved for its new chats and its existing ones, with what each had before.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotLaunchSchema, type BotLaunch } from './bot-launch'

/** A chat's model and effort as its record holds them; null where it holds none. */
export type BotModelValues = { model: string | null; effort: string | null }

/** Why a conversation in the bot's home is left as it is. */
export type BotModelChatSkip =
  /** Runs another agent than the bot's; a model for the bot's agent means nothing to it. */
  | 'provider-mismatch'
  /** A Dispatch's worker, even one working in the bot's home: workers keep their own models. */
  | 'worker'
  /** Run by another host, which keeps its record. */
  | 'other-host'
  /** Its record, or the session a /clear continued it in, can't be read here. */
  | 'unverifiable'

/** One conversation in a bot's home, as a model change sees it. */
export type BotModelChat = {
  /** The session running the conversation now; a /clear moves it on. */
  sessionId: string
  /** Its lineage's root, the id `orca bot chats` prints. */
  id: string
  title: string | null
  home: boolean
  /** Closed or an earlier Home Chat: it takes no mail, but reopening it starts it on its record. */
  closed: boolean
  provider: string
  current: BotModelValues
  skip?: BotModelChatSkip
}

/** What a set or restore did to one chat. `pending-live` waits for its running agent to rest;
 *  `skipped-changed` is a chat someone moved since the set, which a restore leaves alone. */
export type BotModelChatOutcome =
  | 'updated'
  | 'unchanged'
  | 'planned'
  | 'pending-live'
  | 'refused'
  | 'skipped-changed'
  | `skipped-${BotModelChatSkip}`

export type BotModelChatResult = {
  sessionId: string
  /** The id `orca bot chats` prints. */
  id: string
  title: string | null
  home: boolean
  provider: string
  previous: BotModelValues
  current: BotModelValues
  outcome: BotModelChatOutcome
  /** Why a write was refused or left pending. */
  reason?: string
}

const NullableChoice = lazyZodSchema(() => z.string().min(1).max(512).nullable())
const Values = lazyZodSchema(() =>
  z.object({ model: NullableChoice, effort: NullableChoice }).strict()
)

/** What a set changed, before and after. The host keeps it; a restore names it by id and puts back
 *  only values still as the set left them. */
export const BotModelReceiptSchema = lazyZodSchema(() =>
  z
    .object({
      botId: z.string().min(1),
      agent: z.string().min(1),
      previousLaunch: BotLaunchSchema.nullable(),
      appliedLaunch: BotLaunchSchema.nullable(),
      /** False while the launch write is only about to happen: a set cut off then proves nothing. */
      launchConfirmed: z.boolean(),
      chats: z.array(
        z
          .object({
            sessionId: z.string().min(1),
            previous: Values,
            applied: Values,
            confirmed: z.boolean()
          })
          .strict()
      )
    })
    .strict()
)

export type BotModelReceipt = z.infer<typeof BotModelReceiptSchema>

export function botModelValues(
  options: Readonly<Record<string, string>> | undefined
): BotModelValues {
  return { model: options?.model ?? null, effort: options?.effort ?? null }
}

/** `options` with model and effort replaced; a null takes the key out, as it was before a pick. */
export function optionsWithBotModel(
  options: Readonly<Record<string, string>> | undefined,
  values: BotModelValues
): Record<string, string> {
  const { model: _model, effort: _effort, ...rest } = options ?? {}
  return {
    ...rest,
    ...(values.model !== null ? { model: values.model } : {}),
    ...(values.effort !== null ? { effort: values.effort } : {})
  }
}

export function sameBotModelValues(a: BotModelValues, b: BotModelValues): boolean {
  return a.model === b.model && a.effort === b.effort
}

export function sameBotLaunch(
  a: BotLaunch | null | undefined,
  b: BotLaunch | null | undefined
): boolean {
  const canonical = (launch: BotLaunch | null | undefined) =>
    launch
      ? JSON.stringify([launch.model ?? null, Object.entries(launch.options ?? {}).sort()])
      : null
  return canonical(a) === canonical(b)
}

/** The bot's launch on a new model and effort; its other picks, effort included when none is given,
 *  stay only while the model does. */
export function botLaunchWithModel(
  launch: BotLaunch | undefined,
  pick: { model: string; effort?: string }
): BotLaunch {
  const kept = launch?.model === pick.model ? launch.options : undefined
  const options = { ...kept, ...(pick.effort ? { effort: pick.effort } : {}) }
  return { model: pick.model, ...(Object.keys(options).length ? { options } : {}) }
}
