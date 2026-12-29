import type { ExecutionHostId } from '../execution-host/execution-host'
import type { CloneTargetCheck } from '../git/clone/clone-target-check'
import type { WslHostWindowsDriveRefusal } from '../remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import type { RepoCreateFailure } from '../repository/creation/repo-create-failure-copy'
import type { DeferredCatalogIcons } from '../repository/appearance/deferred-catalog-icons'
import type { BaseRefDefaultResult, Repo } from '../repository/repo-types'
import type { SetupConfig } from '../workspace-setup/hooks/orca-hook-setup-config'
import type { OrcaHooks, SetupRunPolicy } from '../workspace-setup/orca-yaml-hook-types'
import type { SetupScriptImportCandidate } from '../workspace-setup/setup-script-imports'
import type {
  RuntimeRepoList,
  RuntimeRepoSearchRefs
} from '../worktree/catalog/runtime-worktree-contracts'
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

type HookScriptTrust = { contentHash: string; scriptContent: string }

type RepoHooksResult = {
  hasHooksFile: boolean
  hooks: OrcaHooks | null
  setupRunPolicy: SetupRunPolicy
  source: 'orca.yaml' | 'legacy' | null
  setupConfig?: SetupConfig | null
  setupTrust?: HookScriptTrust
  /** Null when no trust is needed; older hosts omit it. */
  archiveTrust?: (HookScriptTrust & { sharedFolder?: string }) | null
}

type RepoListReply = RuntimeRepoList &
  DeferredCatalogIcons & {
    repoIconIds?: Record<string, string>
    snapshotId?: string
    canonicalProjectOrder?: string[]
    /** True for an empty project-order.json too, so a paired web drag can seed it. */
    canonicalProjectOrderActive?: boolean
  }

export type RepoRpcResults = {
  'repo.add': { repo: Repo }
  'repo.addRemote': { repo: Repo }
  'repo.baseRefDefault': BaseRefDefaultResult
  'repo.checkCloneTarget': { target: CloneTargetCheck }
  'repo.clone': { repo: Repo }
  'repo.create':
    | { repo: Repo }
    | (RepoCreateFailure & { windowsDriveRefusal?: WslHostWindowsDriveRefusal })
  'repo.defaultCreateParent': { parentPath: string }
  'repo.enclosingGitRepo': { rootPath: string | null }
  'repo.gitAvailable': { available: boolean }
  'repo.hooks': RepoHooksResult
  'repo.hooksCheck': HookCheckResult
  'repo.issueCommandRead': IssueCommandReadResult
  /** `unchanged` only answers a call that sent `afterSnapshotId`. */
  'repo.list': RepoListReply | { unchanged: true; snapshotId: string }
  'repo.reorder': { status: 'applied' | 'rejected' }
  'repo.saveSparsePreset': { preset: SparsePreset }
  'repo.searchRefs': RuntimeRepoSearchRefs
  'repo.setBaseRef': { repo: Repo }
  'repo.setHidden': { repo: Repo; hostId: ExecutionHostId; hidden: boolean }
  'repo.setupScriptImports': SetupScriptImportCandidate[]
  'repo.show': { repo: Repo }
  'repo.sparsePresets': { presets: SparsePreset[] }
  'repo.update': { repo: Repo }
}
