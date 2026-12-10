import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotEnvRowsSchema } from '../bots/bot-env'
import { OptionalString } from './rpc-param-primitives'

// Absent botId: the bot whose chat ran the command.
const Target = { botId: OptionalString, callerSessionId: OptionalString }

export const BotEnvList = lazyZodSchema(() => z.object(Target))

// The bot's whole set of variables; a row with `keep` leaves its saved value as it is.
export const BotEnvSave = lazyZodSchema(() => z.strictObject({ ...Target, env: BotEnvRowsSchema }))
