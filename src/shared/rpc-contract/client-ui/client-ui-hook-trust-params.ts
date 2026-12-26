import { z } from 'zod'
import { isSafePersistedRecordKey } from '../../agent-session/view/pane-key-timestamp-record'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

const SafeRepoId = lazyZodSchema(() =>
  requiredString('Missing repo id').refine(isSafePersistedRecordKey, {
    message: 'Invalid repo id'
  })
)

const HookTrustKind = lazyZodSchema(() =>
  z.enum([
    'setup',
    'initialize',
    'refresh',
    'commands',
    'archive',
    'issueCommand',
    'issuePrompt',
    'reviewCommand',
    'vmRecipe'
  ])
)

export const UiMutateOrcaHookTrust = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({
      action: z.literal('confirm'),
      repoId: SafeRepoId,
      kind: HookTrustKind,
      contentHash: requiredString('Missing content hash').pipe(z.string().max(128))
    }),
    z.object({
      action: z.literal('alwaysTrust'),
      repoId: SafeRepoId
    }),
    z.object({
      action: z.literal('clear'),
      repoId: SafeRepoId
    })
  ])
)

export type UiMutateOrcaHookTrustParams = z.infer<typeof UiMutateOrcaHookTrust>
