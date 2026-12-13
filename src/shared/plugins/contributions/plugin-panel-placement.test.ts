import { describe, expect, it } from 'vitest'
import { pluginPanelContributionSchema } from './plugin-panel-contribution'
import { PLUGIN_PANEL_PLACEMENT_SINCE } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_SCHEMA_NEWEST_SINCE } from '../installation/plugin-host-version'
import { satisfiesOrcaEngineRange } from '../manifest/plugin-manifest-engine-range'
import { pluginEngineFloor } from '../manifest/plugin-engine-floor'
import { parsePluginManifest } from '../manifest/plugin-manifest'

const panel = { id: 'board', title: 'Board', entry: 'dist/panel.html' }
const page = { ...panel, placement: 'left-navigation' }

function manifestWith(panels: unknown[], floor = PLUGIN_PANEL_PLACEMENT_SINCE): unknown {
  return {
    manifestVersion: 2,
    execution: 'sandboxed-ui',
    id: 'board',
    name: 'Board',
    version: '1.0.0',
    engines: { orca: `>=${floor}` },
    pluginApi: 1,
    contributes: { panels },
    capabilities: []
  }
}

/** The legacy format: `publisher` is required and there is no `execution`. */
function legacyManifestWith(panels: unknown[], floor: string): unknown {
  return {
    manifestVersion: 1,
    id: 'board',
    publisher: 'samples',
    name: 'Board',
    version: '1.0.0',
    engines: { orca: `>=${floor}` },
    pluginApi: 1,
    contributes: { panels },
    capabilities: []
  }
}

describe('panel placement', () => {
  it('allows one left-navigation panel per plugin, beside any number of right-sidebar panels', () => {
    expect(parsePluginManifest(manifestWith([page, { ...panel, id: 'side' }]))).toMatchObject({
      ok: true
    })
    const two = parsePluginManifest(manifestWith([page, { ...page, id: 'second' }]))
    expect(two.ok).toBe(false)
    expect(JSON.stringify(two)).toContain(
      'at most 1 panel per plugin may use placement \\"left-navigation\\"'
    )
  })

  it('is read by this build, so a development build accepts the floor the field needs', () => {
    expect(
      satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${PLUGIN_PANEL_PLACEMENT_SINCE}`)
    ).toBe(true)
    expect(pluginEngineFloor(pluginPanelContributionSchema, page)).toEqual({
      version: PLUGIN_PANEL_PLACEMENT_SINCE,
      field: 'placement'
    })
  })

  it('refuses a manifest of either format whose engine floor is older than the field', () => {
    expect(parsePluginManifest(manifestWith([page], '1.4.291')).ok).toBe(false)
    expect(parsePluginManifest(legacyManifestWith([page], '1.4.291')).ok).toBe(false)
    // The legacy fixture is valid apart from its floor: the same manifest passes with the right one.
    expect(
      parsePluginManifest(legacyManifestWith([page], PLUGIN_PANEL_PLACEMENT_SINCE))
    ).toMatchObject({ ok: true })
  })
})
