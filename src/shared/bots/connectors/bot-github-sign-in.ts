import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** `owner/name`, as the cloud takes it. */
export const GITHUB_REPOSITORY_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9_-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/

/** The Orca app's own user on GitHub: whom a bot without an account works as. */
export type GitHubAppUser = { login: string; userId: string }

// POST `${github}/bots/<id>/sign-in`: the app's one-hour sign-in for one repository, or why none.
export const ConnectorGitHubBotSignIn = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      token: z.string().min(1),
      expiresAt: z.iso.datetime({ offset: true }),
      login: z.string().min(1),
      userId: z.string().regex(/^\d+$/),
      /** How far it reaches code. A cloud that doesn't say hands out none without write. */
      code: z.enum(['write', 'read', 'none']).default('write')
    }),
    z.object({ ok: z.literal(false), error: z.string() })
  ])
)

/** What a bot's git and gh work with in a repository. `computer`: whatever is signed in there; `account`:
 *  the one connected to the bot, in every repository. `never`: not the computer's own sign-in either. */
export type BotGitHubSignIn =
  | { as: 'computer' }
  /** `code`: all it may do with code there, where that isn't everything. */
  | { as: 'app'; login: string; token: string; code?: 'read' | 'none' }
  | { as: 'account'; login: string; token: string }
  | { as: 'nobody'; message: string; never?: true }

export function gitHubAppUserAddress({ login, userId }: GitHubAppUser): string {
  return `${userId}+${login}@users.noreply.github.com`
}
