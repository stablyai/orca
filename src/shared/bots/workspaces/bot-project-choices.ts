// What a teammate with full access picks a shared bot's project and skills from: its owner's projects,
// which the teammate's own lists leave out.
import type { Project, ProjectHostSetup } from '../../project/project-types'
import type { Repo } from '../../repository/repo-types'
import type { Bot } from '../core/bot-record-schemas'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../execution-host/execution-host'
import { getProjectHostIds } from '../../project/catalog/project-compatibility-host-merge'

export type BotProjectChoices = {
  /** `config` on the bot's own project alone: the secrets it names, never a value. */
  projects: (Pick<Project, 'id' | 'displayName' | 'badgeColor'> & {
    config?: Pick<NonNullable<Project['config']>, 'secretDeclarations'>
  })[]
  repos: Pick<Repo, 'id' | 'displayName' | 'path'>[]
}

/** The projects a bot can be given: those on its own host, and the one it has. */
export function projectsForBot(
  bot: Pick<Bot, 'projectId'> & { hostId: string },
  projects: readonly Project[],
  setups: readonly ProjectHostSetup[],
  repos: readonly Repo[]
): Project[] {
  return projects.filter((project) => {
    if (project.id === bot.projectId) {
      return true
    }
    const hostIds = [...getProjectHostIds(project, setups, repos)]
    return hostIds.some(
      (hostId) =>
        hostId === bot.hostId ||
        // This computer's Orca also stores the projects on its SSH hosts.
        (bot.hostId === LOCAL_EXECUTION_HOST_ID && parseExecutionHostId(hostId)?.kind === 'ssh')
    )
  })
}
