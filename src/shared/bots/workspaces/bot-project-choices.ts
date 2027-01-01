import type { Project, ProjectSecretDeclaration } from '../../project/project-types'
import type { Repo } from '../../repository/repo-types'

/** What a teammate with full access picks a shared bot's project and skills from: its owner's projects,
 *  which the teammate's own lists leave out. */
export type BotProjectChoices = {
  /** `config` on the bot's own project alone: the secrets it names, never a value. */
  projects: (Pick<Project, 'id' | 'displayName' | 'badgeColor'> & {
    config?: { secretDeclarations: Pick<ProjectSecretDeclaration, 'name' | 'description'>[] }
  })[]
  /** No folder: where the owner keeps them stays on the owner's computer. */
  repos: Pick<Repo, 'id' | 'displayName'>[]
}
