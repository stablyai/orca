// Browser pages/session profile are records; host-reported addresses and titles are facts rather than layout.

import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf } from '../workspace-layout-command-types'
import { holdsBrowserPage } from './workspace-layout-content-commands'
import type { LayoutBrowserTab, WorkspaceLayoutModel } from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'

/** Repeated page opens are idempotent; refuse pages held by another tab. */
export function openBrowserPage(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openBrowserPage'>
): Applied {
  return withPageIds(model, command, (pageIds) =>
    pageIds.includes(command.pageId)
      ? pageIds
      : holdsBrowserPage(model, command.pageId)
        ? 'page_exists'
        : [...pageIds, command.pageId]
  )
}

export function closeBrowserPage(
  model: WorkspaceLayoutModel,
  command: CommandOf<'closeBrowserPage'>
): Applied {
  return withPageIds(model, command, (pageIds) => pageIds.filter((id) => id !== command.pageId))
}

export function replaceTabContent(
  model: WorkspaceLayoutModel,
  command: CommandOf<'replaceTabContent'>
): Applied {
  const { browserTabId, pageId, newPageId } = command.replacement
  return withPageIds(model, { workspace: command.workspace, browserTabId }, (pageIds) => {
    if (pageIds.includes(newPageId)) {
      return pageIds
    }
    if (holdsBrowserPage(model, newPageId)) {
      return 'page_exists'
    }
    return pageIds.includes(pageId)
      ? pageIds.map((id) => (id === pageId ? newPageId : id))
      : [...pageIds, newPageId]
  })
}

export function setBrowserTabProfile(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setBrowserTabProfile'>
): Applied {
  return withRecord(model, command, (record) => ({
    ...record,
    sessionProfileId: command.profileId,
    sessionPartition: command.sessionPartition
  }))
}

function withPageIds(
  model: WorkspaceLayoutModel,
  command: { workspace: string; browserTabId: string },
  change: (pageIds: string[]) => string[] | 'page_exists'
): Applied {
  return withRecord(model, command, (record) => {
    const pageIds = change(record.pageIds ?? [])
    return pageIds === 'page_exists' ? pageIds : { ...record, pageIds }
  })
}

function withRecord(
  model: WorkspaceLayoutModel,
  command: { workspace: string; browserTabId: string },
  change: (record: LayoutBrowserTab) => LayoutBrowserTab | 'page_exists'
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const records = workspace.browserTabs ?? []
  const record = records.find((entry) => entry.id === command.browserTabId)
  if (!record) {
    return refuse('tab_not_found')
  }
  const next = change(record)
  if (next === 'page_exists') {
    return refuse(next)
  }
  return applied(
    withWorkspace(model, command.workspace, {
      ...workspace,
      browserTabs: records.map((entry) => (entry === record ? next : entry))
    }),
    { tabId: command.browserTabId }
  )
}

/** A desktop re-adopting its own tab refreshes when it last hosted it, nothing else. */
export function withRefreshedClientHost(
  repeat: Extract<Applied, { ok: true }>,
  key: string,
  browserTabId: string,
  clientHost: NonNullable<CommandOf<'openBrowserTab'>['clientHost']>
): Applied {
  const workspace = repeat.model.workspaces[key]!
  const record = workspace.browserTabs?.find((entry) => entry.id === browserTabId)
  if (
    !record?.clientHost ||
    record.clientHost.browserHostClientId !== clientHost.browserHostClientId
  ) {
    return repeat
  }
  return applied(
    withWorkspace(repeat.model, key, {
      ...workspace,
      browserTabs: (workspace.browserTabs ?? []).map((entry) =>
        entry === record
          ? { ...entry, clientHost: { ...record.clientHost!, savedAt: clientHost.savedAt } }
          : entry
      )
    }),
    repeat.result
  )
}
