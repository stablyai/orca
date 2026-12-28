import type { Repo } from '../../repository/repo-types'
import type { ProjectSectionEntry } from './project-section-grouping'
import type { Worktree } from '../../worktree/types'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'

export type OrderedGroupEntry = [string, WorktreeGroupEntry]

export type WorktreeGroupEntry = ProjectSectionEntry<Worktree> & {
  registrations?: Repo[]
  /** Folder rows need their owning group even outside repo grouping. */
  folderWorkspaces?: RenderableFolderWorkspace[]
}
