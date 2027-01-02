import { parseHostStableKey } from '../automations/ownership/automation-owner-key'
import { MAX_CLIENT_HOSTED_BROWSER_CLOSE_INTENTS as MAX_ORCAD_MIGRATION_CLIENT_HOSTED_BROWSER_CLOSE_INTENTS } from '../workspace-session/client-hosted-browser-close-intent'
import type {
  OrcadMigrationClientHostedBrowserCloseIntent,
  OrcadMigrationUiRoutingState
} from './orcad-migration-client-state'
import type { PersistedMobileClientTabSelections } from '../orca-profiles/persisted-state-types'
import type { ManualRepoOrderEntry, WorkspaceHostOrder } from '../ui-chrome/ui-chrome-types'
import type { SavedPortForward } from '../remote-runtime/ssh/ssh-types'
import {
  isWorkspaceHostId,
  isWorkspaceHostScope,
  nullableString,
  parseSavedPortForwards as parseSavedPortForwardsValue,
  parseStringArray
} from './orcad-migration-client-state-value-validation'
import { requiredRecord } from './orcad-migration-dormant-value-validation'
import { isPlainRecord } from '../validation/plain-record'

const MAX_ORCAD_MIGRATION_CLIENT_SELECTIONS = 4_096
const MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES = 16_384
const MAX_ORCAD_MIGRATION_SAVED_PORT_FORWARDS = 256

export function parseClientHostedBrowserCloseIntents(
  value: unknown
): OrcadMigrationClientHostedBrowserCloseIntent[] {
  if (!Array.isArray(value)) {
    throw new Error('orcad_migration_dormant_client_close_intents_invalid')
  }
  if (value.length > MAX_ORCAD_MIGRATION_CLIENT_HOSTED_BROWSER_CLOSE_INTENTS) {
    throw new Error('orcad_migration_dormant_client_close_intents_too_many')
  }
  const seen = new Set<string>()
  return value.map((entry) => {
    const record = requiredRecord(entry, 'orcad_migration_dormant_client_close_intent_invalid')
    if (
      typeof record.sourceEnvironmentId !== 'string' ||
      !record.sourceEnvironmentId ||
      record.sourceEnvironmentId.length > 256
    ) {
      throw new Error('orcad_migration_dormant_client_close_intent_environment_invalid')
    }
    if (typeof record.browserPageId !== 'string' || !record.browserPageId) {
      throw new Error('orcad_migration_dormant_client_close_intent_page_invalid')
    }
    if (typeof record.worktreeId !== 'string' || !record.worktreeId) {
      throw new Error('orcad_migration_dormant_client_close_intent_worktree_invalid')
    }
    if (!Number.isSafeInteger(record.closedAt) || Number(record.closedAt) < 0) {
      throw new Error('orcad_migration_dormant_client_close_intent_timestamp_invalid')
    }
    const parsed = {
      sourceEnvironmentId: record.sourceEnvironmentId,
      browserPageId: record.browserPageId,
      worktreeId: record.worktreeId,
      closedAt: Number(record.closedAt)
    } satisfies OrcadMigrationClientHostedBrowserCloseIntent
    const key = `${parsed.sourceEnvironmentId}\0${parsed.browserPageId}\0${parsed.worktreeId}`
    if (seen.has(key)) {
      throw new Error('orcad_migration_dormant_client_close_intent_duplicate')
    }
    seen.add(key)
    return parsed
  })
}

export function parseMobileSelections(value: unknown): PersistedMobileClientTabSelections {
  const record = requiredRecord(value, 'orcad_migration_dormant_mobile_selections_invalid')
  const result: PersistedMobileClientTabSelections = {}
  let count = 0
  for (const [deviceId, byWorktree] of Object.entries(record)) {
    if (!deviceId || !isPlainRecord(byWorktree)) {
      throw new Error('orcad_migration_dormant_mobile_selections_invalid')
    }
    const entries: PersistedMobileClientTabSelections[string] = {}
    for (const [worktreeId, rawSelection] of Object.entries(byWorktree)) {
      if (!worktreeId || !isPlainRecord(rawSelection)) {
        throw new Error('orcad_migration_dormant_mobile_selection_invalid')
      }
      const activeTabId = nullableString(rawSelection.activeTabId)
      const activeGroupId = nullableString(rawSelection.activeGroupId)
      const activeTabIdByGroupId = requiredRecord(
        rawSelection.activeTabIdByGroupId,
        'orcad_migration_dormant_mobile_selection_tabs_invalid'
      )
      const tabs: Record<string, string> = {}
      for (const [groupId, tabId] of Object.entries(activeTabIdByGroupId)) {
        if (!groupId || typeof tabId !== 'string' || !tabId) {
          throw new Error('orcad_migration_dormant_mobile_selection_tabs_invalid')
        }
        tabs[groupId] = tabId
      }
      const recentTabIds = rawSelection.recentTabIds
      if (
        recentTabIds !== undefined &&
        !(
          Array.isArray(recentTabIds) &&
          recentTabIds.every((tabId): tabId is string => typeof tabId === 'string' && !!tabId)
        )
      ) {
        throw new Error('orcad_migration_dormant_mobile_selection_tabs_invalid')
      }
      const selectedAt = rawSelection.selectedAt
      if (
        selectedAt !== undefined &&
        (typeof selectedAt !== 'number' || !Number.isFinite(selectedAt) || selectedAt <= 0)
      ) {
        throw new Error('orcad_migration_dormant_mobile_selection_tabs_invalid')
      }
      const selectedAtReplaced = rawSelection.selectedAtReplaced
      if (selectedAtReplaced !== undefined && typeof selectedAtReplaced !== 'boolean') {
        throw new Error('orcad_migration_dormant_mobile_selection_tabs_invalid')
      }
      if (
        !activeTabId &&
        !activeGroupId &&
        Object.keys(tabs).length === 0 &&
        selectedAt === undefined
      ) {
        continue
      }
      entries[worktreeId] = {
        activeTabId,
        activeGroupId,
        activeTabIdByGroupId: tabs,
        ...(recentTabIds ? { recentTabIds } : {}),
        ...(selectedAt !== undefined ? { selectedAt } : {}),
        ...(selectedAt !== undefined && selectedAtReplaced === true
          ? { selectedAtReplaced: true }
          : {})
      }
      count += 1
      if (count > MAX_ORCAD_MIGRATION_CLIENT_SELECTIONS) {
        throw new Error('orcad_migration_dormant_mobile_selections_too_many')
      }
    }
    if (Object.keys(entries).length > 0) {
      result[deviceId] = entries
    }
  }
  return result
}

export function parseUiRouting(value: unknown): OrcadMigrationUiRoutingState {
  const record = requiredRecord(value, 'orcad_migration_dormant_ui_routing_invalid')
  const result: OrcadMigrationUiRoutingState = {}
  if ('lastActiveRepoId' in record) {
    result.lastActiveRepoId = nullableString(record.lastActiveRepoId)
  }
  if ('lastActiveWorktreeId' in record) {
    result.lastActiveWorktreeId = nullableString(record.lastActiveWorktreeId)
  }
  if ('filterRepoIds' in record) {
    result.filterRepoIds = parseStringArray(
      record.filterRepoIds,
      MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES
    )
  }
  if ('showDotfilesByWorktree' in record) {
    const entries = requiredRecord(
      record.showDotfilesByWorktree,
      'orcad_migration_dormant_ui_dotfiles_invalid'
    )
    if (Object.keys(entries).length > MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES) {
      throw new Error('orcad_migration_dormant_ui_routing_too_many')
    }
    result.showDotfilesByWorktree = {}
    for (const [key, enabled] of Object.entries(entries)) {
      if (!key || typeof enabled !== 'boolean') {
        throw new Error('orcad_migration_dormant_ui_dotfiles_invalid')
      }
      result.showDotfilesByWorktree[key] = enabled
    }
  }
  if ('setupScriptPromptDismissedRepoIds' in record) {
    result.setupScriptPromptDismissedRepoIds = parseStringArray(
      record.setupScriptPromptDismissedRepoIds,
      MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES
    )
  }
  if ('manualRepoOrder' in record) {
    const entries = record.manualRepoOrder
    if (!Array.isArray(entries) || entries.length > MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES) {
      throw new Error('orcad_migration_dormant_ui_routing_invalid')
    }
    result.manualRepoOrder = entries.map((entry) => {
      const parsed = requiredRecord(entry, 'orcad_migration_dormant_ui_manual_order_invalid')
      const hostId = parsed.hostId
      if (!isWorkspaceHostId(hostId) || typeof parsed.repoId !== 'string' || !parsed.repoId) {
        throw new Error('orcad_migration_dormant_ui_manual_order_invalid')
      }
      const orderEntry: ManualRepoOrderEntry = { hostId, repoId: parsed.repoId }
      return orderEntry
    })
  }
  if ('workspaceHostScope' in record) {
    if (!isWorkspaceHostScope(record.workspaceHostScope)) {
      throw new Error('orcad_migration_dormant_ui_host_scope_invalid')
    }
    result.workspaceHostScope = record.workspaceHostScope
  }
  if ('visibleWorkspaceHostIds' in record) {
    if (record.visibleWorkspaceHostIds !== null) {
      const ids = parseStringArray(
        record.visibleWorkspaceHostIds,
        MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES
      )
      const hostIds: WorkspaceHostOrder = ids.filter(isWorkspaceHostId)
      if (hostIds.length !== ids.length) {
        throw new Error('orcad_migration_dormant_ui_visible_hosts_invalid')
      }
      result.visibleWorkspaceHostIds = hostIds
    } else {
      result.visibleWorkspaceHostIds = null
    }
  }
  if ('workspaceHostOrder' in record) {
    const ids = parseStringArray(
      record.workspaceHostOrder,
      MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES
    )
    const hostIds: WorkspaceHostOrder = ids.filter(isWorkspaceHostId)
    if (hostIds.length !== ids.length) {
      throw new Error('orcad_migration_dormant_ui_host_order_invalid')
    }
    result.workspaceHostOrder = hostIds
  }
  if ('automationHostFilter' in record) {
    const filter = requiredRecord(
      record.automationHostFilter,
      'orcad_migration_dormant_ui_automation_filter_invalid'
    )
    if (filter.kind === 'all') {
      result.automationHostFilter = { kind: 'all' }
    } else if (
      filter.kind === 'host' &&
      typeof filter.hostKey === 'string' &&
      filter.hostKey &&
      parseHostStableKey(filter.hostKey)
    ) {
      result.automationHostFilter = { kind: 'host', hostKey: filter.hostKey }
    } else {
      throw new Error('orcad_migration_dormant_ui_automation_filter_invalid')
    }
  }
  if ('acknowledgedAgentsByPaneKey' in record) {
    const entries = requiredRecord(
      record.acknowledgedAgentsByPaneKey,
      'orcad_migration_dormant_ui_acknowledgements_invalid'
    )
    if (Object.keys(entries).length > MAX_ORCAD_MIGRATION_CLIENT_ROUTING_ENTRIES) {
      throw new Error('orcad_migration_dormant_ui_routing_too_many')
    }
    result.acknowledgedAgentsByPaneKey = {}
    for (const [key, timestamp] of Object.entries(entries)) {
      if (!key || typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
        throw new Error('orcad_migration_dormant_ui_acknowledgements_invalid')
      }
      result.acknowledgedAgentsByPaneKey[key] = timestamp
    }
  }
  return result
}

export function parseSavedPortForwards(value: unknown): SavedPortForward[] {
  return parseSavedPortForwardsValue(value, MAX_ORCAD_MIGRATION_SAVED_PORT_FORWARDS)
}
