import type { CloneTargetCheck } from '../git/clone/clone-target-check'
import type { WslHostWindowsDriveRefusal } from '../remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import type { RepoCreateFailure } from '../repository/creation/repo-create-failure-copy'
import type { BaseRefDefaultResult, Repo } from '../repository/repo-types'
import type { OrcaHooks } from '../workspace-setup/orca-yaml-hook-types'
import type { SetupScriptImportCandidate } from '../workspace-setup/setup-script-imports'
import type { RuntimeRepoSearchRefs } from '../worktree/catalog/runtime-worktree-contracts'
import type { SparsePreset } from '../worktree/create-types'

export type HookCheckResult = {
  status?: 'ok' | 'error'
  hasHooks: boolean
  hooks: OrcaHooks | null
  mayNeedUpdate: boolean
  /** A background check refused because the repo's WSL distro is stopped or didn't answer. */
  unavailable?: 'wsl-distro-stopped' | 'wsl-distro-unverifiable'
}

export type IssueCommandReadResult = {
  status?: 'ok' | 'error'
  localContent: string | null
  sharedContent: string | null
  effectiveContent: string | null
  localFilePath: string
  source: 'local' | 'shared' | 'none'
  localUntracked?: true
  /** A stopped WSL distro refused the read; the content is unknown, not empty. */
  refusedWslDistro?: string
}

export type RepoRpcResults = {
  'repo.add': { repo: Repo }
  'repo.baseRefDefault': BaseRefDefaultResult
  'repo.checkCloneTarget': { target: CloneTargetCheck }
  'repo.clone': { repo: Repo }
  'repo.create':
    | { repo: Repo }
    | (RepoCreateFailure & { windowsDriveRefusal?: WslHostWindowsDriveRefusal })
  'repo.defaultCreateParent': { parentPath: string }
  'repo.enclosingGitRepo': { rootPath: string | null }
  'repo.gitAvailable': { available: boolean }
  'repo.hooksCheck': HookCheckResult
  'repo.issueCommandRead': IssueCommandReadResult
  'repo.reorder': { status: 'applied' | 'rejected' }
  'repo.reviewCommandRead': IssueCommandReadResult
  'repo.saveSparsePreset': { preset: SparsePreset }
  'repo.searchRefs': RuntimeRepoSearchRefs
  'repo.setupScriptImports': SetupScriptImportCandidate[]
  'repo.sparsePresets': { presets: SparsePreset[] }
  'repo.update': { repo: Repo }
}
