// Which GitHub repositories a bot uses: absent, every one its orgs give the Orca app; a list, only those.
// Every path that brings the bot GitHub work (a mention, an automation's event, a new automation) asks here.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { GITHUB_ID_PATTERN } from '../connector-bot-github-contract'
import type { Bot } from './bot-record-schemas'

export const BOT_MAX_GITHUB_REPOS = 100

/** owner/name, as GitHub spells a repository. */
export const GITHUB_REPO_FULL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[\w.-]{1,100}$/

export const BotGitHubRepoSchema = lazyZodSchema(() =>
  z.object({
    fullName: z.string().regex(GITHUB_REPO_FULL_NAME_PATTERN),
    /** GitHub's id, when Orca Cloud named it: it outlives a rename, so it decides when both sides have one. */
    repoId: z.string().regex(GITHUB_ID_PATTERN).optional()
  })
)
export type BotGitHubRepo = z.infer<typeof BotGitHubRepoSchema>

/** A repository as something that happened in it names it; either part may be unknown. */
export type GitHubRepoSeen = { fullName?: string; repoId?: string }

const GITHUB_REF = /^github:[^:]+:([1-9]\d{0,19})(?::|$)/
const NAME_OR_THREAD = /^([A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[\w.-]+?)(?:\.git)?(?:#\d+)?$/
const GITHUB_LINK =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[\w.-]+?)(?:\.git)?(?:[/?#]|$)/i

/** The repository a ref (github:<installation>:<repoId>[:…]), an owner/name[#n] or a github.com link names. */
export function gitHubRepoOf(value: string | undefined): GitHubRepoSeen | null {
  const text = value?.trim()
  if (!text) {
    return null
  }
  const ref = GITHUB_REF.exec(text)
  if (ref) {
    return { repoId: ref[1] }
  }
  const fullName = (NAME_OR_THREAD.exec(text) ?? GITHUB_LINK.exec(text))?.[1]
  return fullName ? { fullName } : null
}

/** What several names of one repository say together; null when none names it. */
export function mergedGitHubRepo(
  values: readonly (string | undefined | GitHubRepoSeen)[]
): GitHubRepoSeen | null {
  let fullName: string | undefined
  let repoId: string | undefined
  for (const value of values) {
    const seen = typeof value === 'object' ? value : gitHubRepoOf(value)
    fullName ??= seen?.fullName
    repoId ??= seen?.repoId
  }
  return fullName || repoId
    ? { ...(fullName ? { fullName } : {}), ...(repoId ? { repoId } : {}) }
    : null
}

/** The repositories the bot is limited to; null when it uses every one. */
export function botGitHubRepos(bot: Pick<Bot, 'github'>): readonly BotGitHubRepo[] | null {
  return bot.github?.repos ?? null
}

function sameGitHubRepo(chosen: BotGitHubRepo, seen: GitHubRepoSeen): boolean {
  if (chosen.repoId && seen.repoId) {
    return chosen.repoId === seen.repoId
  }
  return (
    seen.fullName !== undefined && chosen.fullName.toLowerCase() === seen.fullName.toLowerCase()
  )
}

/** Whether GitHub work in a repository may reach the bot. A limited bot refuses one it can't place. */
export function botTakesGitHubRepo(bot: Pick<Bot, 'github'>, seen: GitHubRepoSeen | null): boolean {
  const chosen = botGitHubRepos(bot)
  if (chosen === null) {
    return true
  }
  return seen !== null && chosen.some((repo) => sameGitHubRepo(repo, seen))
}

/** The plain refusal for work in a repository the bot doesn't use. */
export function gitHubRepoNotChosen(botName: string, repo: string): string {
  return (
    `${repo} isn't among the GitHub repositories ${botName} uses. ` +
    `Its owner can add it under Repositories on ${botName}'s GitHub connector in Orca, or ${botName} can ask with \`orca bot connectors --offer github --repos ${repo}\`.`
  )
}

/** The repository names a person typed, one per name, in the order typed; throws on one GitHub can't spell. */
export function parseGitHubRepoNames(input: readonly string[]): string[] {
  const names = new Map<string, string>()
  for (const raw of input.flatMap((entry) => entry.split(','))) {
    const text = raw.trim()
    if (!text) {
      continue
    }
    const fullName = gitHubRepoOf(text)?.fullName
    if (!fullName || !GITHUB_REPO_FULL_NAME_PATTERN.test(fullName)) {
      throw new Error(`"${text}" isn't a GitHub repository; name it as owner/name.`)
    }
    names.set(fullName.toLowerCase(), names.get(fullName.toLowerCase()) ?? fullName)
  }
  if (names.size > BOT_MAX_GITHUB_REPOS) {
    throw new Error(`A bot can be limited to at most ${BOT_MAX_GITHUB_REPOS} repositories.`)
  }
  return [...names.values()]
}
