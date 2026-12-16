import { describe, expect, it } from 'vitest'
import { PLUGIN_SCHEMA_NEWEST_SINCE } from '../installation/plugin-host-version'
import { satisfiesOrcaEngineRange } from '../manifest/plugin-manifest-engine-range'
import { parseHostPluginManifest, parsePluginManifest } from '../manifest/plugin-manifest'
import { PLUGIN_PANEL_PLACEMENT_SINCE } from '../manifest/plugin-schema-field-docs'

const panel = { id: 'board', title: 'Board', entry: 'dist/board.html' }
const tabPanel = { ...panel, placement: 'tab' }
const workspaceRead = [{ kind: 'workspace:read' }]

function manifestWith(
  contributes: Record<string, unknown>,
  capabilities: unknown[] = []
): Record<string, unknown> {
  return {
    manifestVersion: 2,
    execution: 'sandboxed-ui',
    id: 'board',
    name: 'Board',
    version: '1.0.0',
    engines: { orca: `>=${PLUGIN_PANEL_PLACEMENT_SINCE}` },
    pluginApi: 1,
    contributes,
    capabilities
  }
}

function errorOf(manifest: Record<string, unknown>): string | null {
  const parsed = parsePluginManifest(manifest)
  return parsed.ok ? null : parsed.error
}

describe('panel placement and scope', () => {
  it('accepts a tab panel that works on a workspace and holds workspace:read', () => {
    const parsed = parsePluginManifest(
      manifestWith({ panels: [{ ...tabPanel, scope: 'workspace' }] }, workspaceRead)
    )
    expect(parsed).toMatchObject({ ok: true })
    expect(parsed.ok && parsed.warnings).toBeUndefined()
    expect(parsed.ok && parsed.manifest.contributes.panels).toEqual([
      { ...panel, placement: 'tab', scope: 'workspace' }
    ])
    // A global tab panel needs no capability.
    expect(errorOf(manifestWith({ panels: [{ ...tabPanel, scope: 'global' }] }))).toBeNull()
    expect(errorOf(manifestWith({ panels: [tabPanel] }))).toBeNull()
  })

  it('leaves a manifest without the new fields as it was', () => {
    const item = { id: 'open', text: 'Board' }
    const parsed = parsePluginManifest({
      ...manifestWith({ panels: [panel], statusBarItems: [item] }),
      engines: { orca: '>=1.4.248' }
    })
    expect(parsed).toMatchObject({ ok: true })
    expect(parsed.ok && parsed.warnings).toBeUndefined()
    expect(parsed.ok && parsed.manifest.contributes.panels).toEqual([panel])
    expect(parsed.ok && parsed.manifest.contributes.statusBarItems).toEqual([item])
  })

  it('refuses a placement or a scope outside its list, naming the field', () => {
    expect(errorOf(manifestWith({ panels: [{ ...panel, placement: 'window' }] }))).toBe(
      'contributes.panels[0].placement: must be one of "sidebar", "tab"'
    )
    expect(errorOf(manifestWith({ panels: [{ ...tabPanel, scope: 'repo' }] }))).toBe(
      'contributes.panels[0].scope: must be one of "global", "workspace"'
    )
  })

  it('accepts scope on a sidebar panel, which warns and is told nothing', () => {
    for (const sidebar of [
      { ...panel, scope: 'workspace' },
      { ...panel, placement: 'sidebar', scope: 'global' }
    ]) {
      const parsed = parsePluginManifest(manifestWith({ panels: [sidebar] }))
      expect(parsed).toMatchObject({ ok: true })
      expect(parsed.ok && parsed.warnings).toEqual([
        'Panel "Board": scope applies only to a panel with placement "tab". This sidebar panel is told nothing about the workspace.'
      ])
    }
  })

  it('refuses a workspace tab panel without workspace:read, naming the capability', () => {
    expect(errorOf(manifestWith({ panels: [{ ...tabPanel, scope: 'workspace' }] }))).toBe(
      'contributes.panels[0].scope: needs the "workspace:read" capability, which is what lets the panel be told its workspace'
    )
  })
})

describe('status bar item panel', () => {
  const command = { id: 'board.tasks', title: 'Tasks', action: 'view.tasks' }

  it('names a panel of the same plugin, in a tab or in the sidebar', () => {
    for (const shown of [tabPanel, panel]) {
      const parsed = parsePluginManifest(
        manifestWith({
          panels: [shown],
          statusBarItems: [{ id: 'open', text: 'Board', panel: 'board' }]
        })
      )
      expect(parsed).toMatchObject({ ok: true })
      expect(parsed.ok && parsed.manifest.contributes.statusBarItems).toEqual([
        { id: 'open', text: 'Board', panel: 'board' }
      ])
    }
  })

  it('refuses a panel the plugin does not contribute', () => {
    expect(
      errorOf(
        manifestWith({ panels: [tabPanel], statusBarItems: [{ id: 'open', panel: 'missing' }] })
      )
    ).toBe('contributes.statusBarItems[0].panel: unknown contributed panel: missing')
  })

  it('refuses an item that names both a command and a panel', () => {
    expect(
      errorOf(
        manifestWith({
          panels: [tabPanel],
          commands: [command],
          statusBarItems: [{ id: 'open', command: 'board.tasks', panel: 'board' }]
        })
      )
    ).toBe(
      'contributes.statusBarItems[0].panel: an item names a command or a panel, not both; drop one'
    )
  })
})

describe('the release that reads panel placement', () => {
  it('is read by this build', () => {
    expect(
      satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${PLUGIN_PANEL_PLACEMENT_SINCE}`)
    ).toBe(true)
  })

  it('checks format 1 panel fields during authoring but still loads installed plugins', () => {
    const legacy = {
      ...manifestWith({ panels: [panel] }),
      manifestVersion: 1,
      publisher: 'acme',
      engines: { orca: '>=1.0.0' }
    }
    expect(errorOf(legacy)).toBeNull()
    for (const contributes of [
      { panels: [tabPanel] },
      { panels: [{ ...panel, scope: 'global' }] },
      { panels: [panel], statusBarItems: [{ id: 'open', panel: 'board' }] }
    ]) {
      const manifest = {
        ...legacy,
        contributes,
        engines: { orca: '>=1.4.248' }
      }
      expect(errorOf(manifest)).toContain('must be at least >=1.4.313')
      expect(parseHostPluginManifest(manifest).ok).toBe(true)
      expect(errorOf({ ...manifest, engines: { orca: '>=1.4.313' } })).toBeNull()
    }
  })

  it('is the engine floor of a manifest that uses any of the three fields', () => {
    const older = { engines: { orca: '>=1.4.312' } }
    expect(errorOf({ ...manifestWith({ panels: [tabPanel] }), ...older })).toBe(
      'engines.orca: must be at least >=1.4.313, because contributes.panels[0].placement needs Orca 1.4.313'
    )
    expect(
      errorOf({ ...manifestWith({ panels: [{ ...panel, scope: 'global' }] }), ...older })
    ).toBe(
      'engines.orca: must be at least >=1.4.313, because contributes.panels[0].scope needs Orca 1.4.313'
    )
    expect(
      errorOf({
        ...manifestWith({ panels: [panel], statusBarItems: [{ id: 'open', panel: 'board' }] }),
        ...older
      })
    ).toBe(
      'engines.orca: must be at least >=1.4.313, because contributes.statusBarItems[0].panel needs Orca 1.4.313'
    )
  })
})
