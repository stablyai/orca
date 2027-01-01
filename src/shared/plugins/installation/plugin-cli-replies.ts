import type { PluginApprovalRequest } from '../approval/plugin-cli-approval'
import type { PluginInstallSourceInfo } from './plugin-install-source-info'

export type PluginCliApprovalOutcome = 'content-only' | 'approve-flag' | 'already-approved'

/** `kept`: an update that asks for nothing new keeps the running version's approval. */
export type PluginCliInstallApproval = PluginCliApprovalOutcome | 'kept' | 'not-approved'

export type PluginCliInstallOutcome = {
  pluginKey: string
  version: string
  previousVersion: string | null
  contentHash: string
  resolvedCommit: string | null
  approval: PluginCliInstallApproval
  /** An approved development copy hid the installed one, so `approval` does not describe it. */
  approvedDevCopy?: true
  source: PluginInstallSourceInfo
}

export type PluginCliUpdateOutcome =
  | ({ status: 'updated' } & PluginCliInstallOutcome)
  | {
      status: 'up-to-date' | 'pinned'
      pluginKey: string
      version: string
      reason: string
      /** Set when `--approve` enabled the current version. */
      approval?: string
      /** The copy `--approve` applied to (a loaded development copy hides the installed one). `enabled` holds even if its worker failed. */
      approvedCopy?: { version: string; isDev: boolean; enabled: boolean }
    }

export type PluginCliUpdateAllResult = {
  updates: PluginCliUpdateOutcome[]
  approvals: PluginApprovalRequest[]
  failed: { pluginKey: string; code: string; message: string }[]
}

export type PluginCliCatalogEntry = {
  id: string
  url: string
  ref: string
  name: string | null
  owner: string | null
  official: boolean
  fetchedAt: number | null
  stale: boolean
  error: string | null
}
