// `orca secret list` (secrets.list): the names an agent can use in this workspace and whether each has
// a value, never a value. On an Orca Cloud workspace the values sit in the session env Orca Cloud
// writes; the names come from that file and from the project's declarations.
import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const SECRETS_LIST_METHOD = 'secrets.list'

export const SecretsListParamsSchema = lazyZodSchema(() =>
  z
    .object({
      /** A hint, used only when this orcad knows the worktree (for its project's declarations). */
      worktreeId: z.string().min(1).max(512).optional()
    })
    .strict()
)
export type SecretsListParams = z.infer<typeof SecretsListParamsSchema>

export type SecretListEntry = {
  name: string
  /** Set in this workspace's environment now (new shells get it). */
  hasValue: boolean
  /** The project declares it (Project Settings or orca.yaml). */
  declared: boolean
  required: boolean
  /** The project's "when to use" note, if it has one. */
  description?: string
}

export type SecretsListResult = {
  secrets: SecretListEntry[]
  /** False off Orca Cloud: there is no session env, so hasValue is always false. */
  cloud: boolean
}
