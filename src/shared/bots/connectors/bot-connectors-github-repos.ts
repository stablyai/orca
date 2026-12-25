// `orca bot connectors` for a bot limited to some GitHub repositories: the row's note and the places it lists.
import type { Bot } from '../../bot-types'
import { botGitHubRepos, botTakesGitHubRepo, mergedGitHubRepo } from './bot-github-repos'
import type { BotConnectorWorkspace } from './bot-connectors-view'

/** A bot limited to some repositories says which; every other repository's events never reach it. */
export function gitHubReposDetail(bot: Pick<Bot, 'github'>): { detail?: string } {
  const repos = bot.github ? botGitHubRepos(bot) : null
  if (repos === null) {
    return {}
  }
  return {
    detail:
      repos.length > 0
        ? `Only these repositories: ${repos.map((repo) => repo.fullName).join(', ')}. Mentions, events and automations anywhere else don't reach you (you can still act there as your owner through gh); \`--offer github --repos owner/name,…\` asks your owner to add others to these.`
        : 'No repositories: your owner chose none, so nothing on GitHub reaches you.'
  }
}

/** The workspaces as a bot limited to some GitHub repositories may use them: only its own repositories. */
export function withChosenGitHubPlaces(
  bot: Pick<Bot, 'github'>,
  workspaces: readonly BotConnectorWorkspace[]
): BotConnectorWorkspace[] {
  return workspaces.map((workspace) =>
    workspace.source === 'github' && workspace.places
      ? {
          ...workspace,
          places: workspace.places.filter((place) =>
            botTakesGitHubRepo(bot, mergedGitHubRepo([place.ref, place.label]))
          )
        }
      : workspace
  )
}
