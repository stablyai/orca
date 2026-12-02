import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  ClientInstanceIdSchema,
  OrcadPeerDesktopsResultSchema
} from './orcad-peer-desktops-contract'

export const ORCAD_SETTLE_WSL_CHATS_METHOD = 'orcad.settleWslChats'

export const OrcadWslExplicitStopSchema = lazyZodSchema(() =>
  z.object({ runtimeId: z.string().min(1), clientInstanceId: ClientInstanceIdSchema }).strict()
)

export const OrcadSettleWslChatsResultSchema = lazyZodSchema(() =>
  OrcadPeerDesktopsResultSchema.extend({
    leftover: z.number().int().nonnegative().nullable()
  })
)

export type OrcadWslExplicitStop = z.infer<typeof OrcadWslExplicitStopSchema>
