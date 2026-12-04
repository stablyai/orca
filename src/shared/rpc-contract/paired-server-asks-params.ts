import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { PeerMailSender } from './orchestration/orchestration-peer-mail-params'

const ID = lazyZodSchema(() => z.string().trim().min(1).max(500))

export const PairedServerAskListParams = lazyZodSchema(() => z.object({ botId: ID.optional() }))

export const PairedServerAskDecideParams = lazyZodSchema(() =>
  z.object({
    messageId: ID,
    // An older phone's once/always allow the server, and its deny is Not now.
    decision: z.enum(['allow', 'not_now', 'once', 'always', 'deny'])
  })
)

export const PairedServerAllowancesParams = lazyZodSchema(() => z.object({ botId: ID }))

export const PairedServerDisallowParams = lazyZodSchema(() =>
  z.object({ botId: ID, serverKey: ID })
)

export const PairedServerServersParams = lazyZodSchema(() => z.object({}))

/** A server this computer is paired to, and whether its agents may message agents here. */
export const PairedServerListItem = lazyZodSchema(() =>
  z.object({
    environmentId: z.string(),
    serverName: z.string(),
    /** The server's host key fingerprint; null while its pairing can't be read. */
    serverKey: z.string().nullable(),
    /** The platform its status named (`process.platform`); null until read, absent from older hosts. */
    platform: z.string().nullish(),
    /** No choice yet: its first ask asks a person once. */
    access: z.enum(['allowed', 'dismissed']).nullable(),
    /** Whether its Orca can send asks; null until its status was read. */
    supported: z.boolean().nullable(),
    /** A shared agent's host: that agent's name, shown with the host; absent for a paired server. */
    sharedAgentName: z.string().optional()
  })
)
export type PairedServerListItem = z.infer<typeof PairedServerListItem>

export const PairedServerServersResult = lazyZodSchema(() =>
  z.object({ servers: z.array(PairedServerListItem) })
)
export type PairedServerServersResult = z.infer<typeof PairedServerServersResult>

export const PairedServerSetAccessParams = lazyZodSchema(() =>
  z.object({ environmentId: ID, allowed: z.boolean() })
)

/** A server's prompt: an agent on a paired server asked an agent here, and a person lets that
 *  server's agents in or not. An older host sends one card per ask, with no `kind`. */
export const PairedServerAskCard = lazyZodSchema(() =>
  z.object({
    messageId: z.string(),
    /** Every ask waiting behind this server's prompt, this one first; absent from older hosts. */
    waitingMessageIds: z.array(z.string()).optional(),
    environmentId: z.string(),
    /** The server's name in this computer's own catalog; absent from older hosts. */
    serverName: z.string().nullish(),
    botId: z.string(),
    /** The agent's name and Home chat, where a phone shows the card; absent from older hosts. */
    botName: z.string().nullish(),
    botChatSessionId: z.string().nullish(),
    /** The server's root chat the ask came from, as `orca_session_id:<id>`. */
    rootSession: z.string(),
    from: z.object({ label: z.string(), sender: PeerMailSender.nullable() }),
    subject: z.string(),
    body: z.string(),
    createdAt: z.string(),
    /** One prompt per server, carrying none of its text; absent from older hosts' per-message cards. */
    kind: z.literal('server_access').optional()
  })
)
export type PairedServerAskCard = z.infer<typeof PairedServerAskCard>

export const PairedServerAskList = lazyZodSchema(() =>
  z.object({ cards: z.array(PairedServerAskCard) })
)
