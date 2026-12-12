// A paired desktop's re-adoption of its own browser tab (layout owner, L315).

import { applied, type Applied } from './workspace-layout-command-steps'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import type { CommandOf } from '../workspace-layout-command-types'
import { withWorkspace } from './workspace-layout-removal'

/** A desktop re-adopting its own tab refreshes when it last hosted it and the pairing it came by. */
export function withRefreshedClientHost(
  repeat: Extract<Applied, { ok: true }>,
  key: string,
  browserTabId: string,
  clientHost: NonNullable<CommandOf<'openBrowserTab'>['clientHost']>
): Applied {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return repeat
  }
  const workspace = repeat.model.workspaces[key]!
  const record = workspace.browserTabs?.find((entry) => entry.id === browserTabId)
  const saved = record?.clientHost
  if (!saved || saved.browserHostClientId !== clientHost.browserHostClientId) {
    return repeat
  }
  return applied(
    withWorkspace(repeat.model, key, {
      ...workspace,
      browserTabs: (workspace.browserTabs ?? []).map((entry) =>
        entry === record
          ? {
              ...entry,
              clientHost: {
                ...saved,
                savedAt: clientHost.savedAt,
                // Re-paired, the desktop comes by a new device id: unpairing that one must drop the tab.
                ...(clientHost.pairedDeviceId ? { pairedDeviceId: clientHost.pairedDeviceId } : {})
              }
            }
          : entry
      )
    }),
    repeat.result
  )
}
