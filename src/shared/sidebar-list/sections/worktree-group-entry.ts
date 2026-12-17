import type { ProjectSectionEntry } from './project-section-grouping'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Worktree } from '../../worktree/types'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'

export type OrderedGroupEntry = [string, WorktreeGroupEntry]

export type WorktreeGroupEntry = ProjectSectionEntry<Worktree> & {
  /** Folder rows need their owning group even outside repo grouping. */
  folderWorkspaces?: RenderableFolderWorkspace[]
  hostPlacement?: { projectKey: string; hostId: ExecutionHostId }
}
