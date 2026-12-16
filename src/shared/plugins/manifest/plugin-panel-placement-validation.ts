import type { RefinementCtx } from 'zod'
import {
  PLUGIN_PANEL_WORKSPACE_SCOPE_CAPABILITY,
  type PluginPanelPlacement,
  type PluginPanelScope
} from '../contributions/plugin-panel-placement'
import { pluginPanelWarningLabel } from './plugin-panel-icon-fallback'

type PlacedPanel = { placement?: PluginPanelPlacement; scope?: PluginPanelScope }

type PanelPlacementManifest = {
  contributes: {
    panels: readonly (PlacedPanel & { id: string })[]
    statusBarItems: readonly { command?: string; panel?: string }[]
  }
  capabilities: readonly { kind: string }[]
}

/**
 * Only a tab panel has a workspace to be told about, so `scope` on any other panel is read as
 * absent; say so. Why accept rather than refuse: a refusal could never be relaxed later without a
 * host at the field's since version rejecting manifests whose floor says they are fine.
 */
export function pluginPanelPlacementWarnings(
  panels: readonly (PlacedPanel & { title: string })[]
): string[] {
  return panels
    .filter((panel) => panel.scope !== undefined && panel.placement !== 'tab')
    .map(
      (panel) =>
        `${pluginPanelWarningLabel(panel.title)}: scope applies only to a panel with placement "tab". This sidebar panel is told nothing about the workspace.`
    )
}

export function usesPanelPlacementFields({ contributes }: PanelPlacementManifest): boolean {
  return (
    contributes.panels.some(
      (panel) => panel.placement !== undefined || panel.scope !== undefined
    ) || contributes.statusBarItems.some((item) => item.panel !== undefined)
  )
}

export function validatePluginPanelPlacement(
  manifest: PanelPlacementManifest,
  ctx: RefinementCtx
): void {
  const readsWorkspaces = manifest.capabilities.some(
    (capability) => capability.kind === PLUGIN_PANEL_WORKSPACE_SCOPE_CAPABILITY
  )
  for (const [index, panel] of manifest.contributes.panels.entries()) {
    if (panel.placement === 'tab' && panel.scope === 'workspace' && !readsWorkspaces) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'panels', index, 'scope'],
        message: `needs the "${PLUGIN_PANEL_WORKSPACE_SCOPE_CAPABILITY}" capability, which is what lets the panel be told its workspace`
      })
    }
  }
  const panels = new Set(manifest.contributes.panels.map((panel) => panel.id))
  for (const [index, item] of manifest.contributes.statusBarItems.entries()) {
    if (item.panel === undefined) {
      continue
    }
    const path = ['contributes', 'statusBarItems', index, 'panel']
    if (item.command !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: 'an item names a command or a panel, not both; drop one'
      })
    }
    if (!panels.has(item.panel)) {
      ctx.addIssue({ code: 'custom', path, message: `unknown contributed panel: ${item.panel}` })
    }
  }
}
