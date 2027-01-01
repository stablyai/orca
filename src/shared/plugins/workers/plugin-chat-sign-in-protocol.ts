import { z } from 'zod'
import { pluginChatAppFieldsSchema } from '../contributions/plugin-chat-app-contribution'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { toSafeDisplayLine } from '../../text/display-text-safety'
import { chatPersonSchema } from './plugin-chat-protocol'

export const CHAT_SIGN_IN_METHOD = 'chat.signIn'
export const CHAT_SIGN_IN_HOST_METHODS = {
  show: 'chat.signInShow',
  ask: 'chat.signInAsk'
} as const

/** A person has to find the phone, and perhaps an administrator. */
export const CHAT_SIGN_IN_TIMEOUT_MS = 15 * 60_000

/** What a QR code of the size that Orca draws can hold. */
const QR_MAX_LENGTH = 1_000

const loginSchema = lazyZodSchema(() => z.record(z.string(), z.string()))
const signInId = () => z.uuid()

export const chatSignInParamsSchema = lazyZodSchema(() =>
  z.object({
    signIn: signInId(),
    app: z.string(),
    name: z.string(),
    fields: loginSchema,
    before: loginSchema.optional()
  })
)

const stepSchema = lazyZodSchema(() =>
  z.object({
    qr: z.string().min(1).max(QR_MAX_LENGTH).optional(),
    // The owner opens it with one press, so only a web page.
    link: z
      .url({ protocol: /^https?$/ })
      .max(4_096)
      .optional(),
    code: z.string().min(1).max(200).transform(toSafeDisplayLine).optional(),
    text: z.string().optional(),
    until: z.number().nonnegative().optional()
  })
)
/** What the person has to do now; it replaces what was shown before. */
export type ChatSignInStep = z.infer<typeof stepSchema>
export const readChatSignInStep = (step: unknown): ChatSignInStep => stepSchema.parse(step)
export const chatSignInShowSchema = lazyZodSchema(() =>
  z.object({ signIn: signInId(), step: stepSchema })
)

export const readChatSignInFields = (fields: unknown) => pluginChatAppFieldsSchema.parse(fields)
export const chatSignInAskSchema = lazyZodSchema(() =>
  z.object({ signIn: signInId(), fields: pluginChatAppFieldsSchema })
)

const signedInSchema = lazyZodSchema(() =>
  z.object({
    // No more than the fields of an entry can hold.
    login: z
      .record(z.string().max(64), z.string().max(8_192))
      .refine((login) => Object.keys(login).length <= 16),
    owner: chatPersonSchema.optional()
  })
)
/** `owner`: who signed in, as the sender of messages to the bot. Orca takes no bot for one. */
export type ChatSignedIn = z.infer<typeof signedInSchema>

export function readChatSignedIn(answer: unknown): ChatSignedIn {
  const { data } = signedInSchema.safeParse(answer)
  if (!data) {
    // Never what was wrong: it may be a part of the login.
    throw new Error('signIn() must return a login, as texts by their names')
  }
  return data
}
