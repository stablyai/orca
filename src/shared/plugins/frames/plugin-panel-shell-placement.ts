import { PLUGIN_HOST_ID_MAX_LENGTH } from '../workers/plugin-host-api-workspace-methods'

/**
 * Part of the frame shell's IIFE (plugin-panel-shell.ts), after `orca` exists: `orca.panel`, which
 * tells a panel where the host placed it. `receivePlacement` reads it from the host's `hello`.
 *
 * `orca.panel.ready` resolves with `{ workspaceId }`: the workspace the panel's tab was opened in,
 * for a tab panel whose manifest sets `scope: "workspace"`, and null for every other panel. It is
 * decided when the tab opens and never changes for that page.
 */
export const PLUGIN_FRAME_PLACEMENT_SCRIPT = `
  var settlePlacement = null
  var placement = new Promise(function (resolve) { settlePlacement = resolve })
  function receivePlacement(hello) {
    if (!settlePlacement) return
    var id = typeof hello.workspaceId === 'string' ? hello.workspaceId.slice(0, ${PLUGIN_HOST_ID_MAX_LENGTH}) : null
    settlePlacement(Object.freeze({ workspaceId: id || null }))
    settlePlacement = null
  }
  if (C.surface === 'panel') orca.panel = Object.freeze({ ready: placement })
`
