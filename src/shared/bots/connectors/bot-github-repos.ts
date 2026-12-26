// Which GitHub repositories reach a bot: absent, every one its orgs give the Orca app; a list, only those.
// Every path that brings the bot GitHub work (a mention, an automation's event, a new automation) asks here.
// A choice and an event match by GitHub's id when both carry one (an opened pull request, a github: ref),
// so the chosen repository keeps reaching the bot after a rename there. Most events name a repository
// only by owner/name: a renamed or moved repository then stops reaching the bot until it is chosen
// again by its new name. Neither lets in a repository the owner didn't choose.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { GITHUB_ID_PATTERN } from '../../connector-bot-github-contract'
import type { Bot } from '../core/bot-record-schemas'

export const BOT_MAX_GITHUB_REPOS = 100

/** owner/name, as GitHub spells a repository. */
export const GITHUB_REPO_FULL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[\w.-]{1,100}$/

export const BotGitHubRepoSchema = lazyZodSchema(() =>
  z.object({
    fullName: z.string().regex(GITHUB_REPO_FULL_NAME_PATTERN),
    /** GitHub's id, when Orca Cloud named it; it decides over the name when the event names one too. */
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

// owner/repo#n, maybe with a part the cloud adds after it per bot (Slack's thread ids end :<botUser>).
const THREAD_ID = /^([A-Za-z0-9][A-Za-z0-9_-]{0,38}\/[\w.-]+)#\d+(?::\S*)?$/

/**
 * The repository a GitHub conversation is in, by every name its delivery gives: the asker's issue or pull
 * request (owner/repo#n, as the contract documents it), its link and message ref, and the conversation's own
 * id, whose shape the hosted cloud keeps to itself (owner/repo#n, that with a suffix, or a github: ref).
 * Null when none names one: a limited bot then refuses it.
 */
export function gitHubThreadRepo(
  externalId: string,
  asker?: { place: { id: string }; url?: string; messageRef?: string }
): GitHubRepoSeen | null {
  const idName = THREAD_ID.exec(externalId.trim())?.[1]
  return mergedGitHubRepo([
    asker?.place.id,
    asker?.url,
    asker?.messageRef,
    idName ? { fullName: idName } : externalId
  ])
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

/** Whether a repository is known to be none of the chosen ones. An id-only ref against a name-only
 *  entry can't be compared, so it rules nothing out. */
export function botGitHubRepoRuledOut(
  bot: Pick<Bot, 'github'>,
  seen: GitHubRepoSeen | null
): boolean {
  if (seen === null || botTakesGitHubRepo(bot, seen)) {
    return false
  }
  return (botGitHubRepos(bot) ?? []).every(
    (repo) =>
      seen.fullName !== undefined || (repo.repoId !== undefined && seen.repoId !== undefined)
  )
}

/** `--offer github` with both --workspace and --repos: the org comes first, then its repositories. */
export const GITHUB_REPOS_WITH_WORKSPACE =
  '--workspace and --repos are separate offers: first `--offer github --workspace <org>` so your owner adds the org, then `--offer github --repos owner/name,…` once it is connected.'

/** The plain refusal for work in a repository that doesn't reach the bot. */
export function gitHubRepoNotChosen(botName: string, repo: string): string {
  return (
    `${repo} isn't among the GitHub repositories ${botName} listens to. ` +
    `Its owner can add it under Repositories on ${botName}'s GitHub connector in Orca, or ${botName} can ask them to add it with \`orca bot connectors --offer github --repos ${repo}\`.`
  )
}

const sameChoice = (a: BotGitHubRepo, b: BotGitHubRepo) =>
  a.repoId && b.repoId
    ? a.repoId === b.repoId
    : a.fullName.toLowerCase() === b.fullName.toLowerCase()

/** The chosen repositories with `added` after them, each once; throws past the cap. */
export function withGitHubRepos(
  chosen: readonly BotGitHubRepo[],
  added: readonly BotGitHubRepo[]
): BotGitHubRepo[] {
  let next = [...chosen]
  for (const repo of added) {
    const at = next.findIndex((entry) => sameChoice(entry, repo))
    if (at === -1) {
      next.push(repo)
      continue
    }
    // One chosen again (maybe by a new name after a rename) takes that name, keeping a saved id, and
    // absorbs every other entry naming the same repository; one with another id is another repository.
    let merged: BotGitHubRepo = { ...next[at], ...repo }
    const folded = new Set<number>()
    next.forEach((entry, index) => {
      const otherId = entry.repoId && merged.repoId && entry.repoId !== merged.repoId
      if (index !== at && sameChoice(entry, repo) && !otherId) {
        merged = { ...entry, ...merged }
        folded.add(index)
      }
    })
    next[at] = merged
    next = next.filter((_, index) => !folded.has(index))
  }
  if (next.length > BOT_MAX_GITHUB_REPOS) {
    throw new GitHubReposTooManyError()
  }
  return next
}

/** Whether every one of these names already reaches the bot: always, for a bot not limited. */
export function botGitHubReposInclude(bot: Pick<Bot, 'github'>, names: readonly string[]): boolean {
  return names.every((name) => botTakesGitHubRepo(bot, { fullName: name }))
}

/** Thrown past BOT_MAX_GITHUB_REPOS, so a picker can say so apart from a name it can't read. */
export class GitHubReposTooManyError extends Error {
  constructor() {
    super(`A bot can be limited to at most ${BOT_MAX_GITHUB_REPOS} repositories.`)
  }
}

/** The repository names a person typed, one per name, in the order typed; throws on one GitHub can't
 *  spell, on none at all, and past the cap. */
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
  if (names.size === 0) {
    throw new Error('Name at least one GitHub repository, as owner/name.')
  }
  if (names.size > BOT_MAX_GITHUB_REPOS) {
    throw new GitHubReposTooManyError()
  }
  return [...names.values()]
}
