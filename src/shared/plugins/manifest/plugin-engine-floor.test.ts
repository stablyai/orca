import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { pluginPanelContributionSchema } from '../contributions/plugin-panel-contribution'
import {
  PLUGIN_STATUS_BAR_ALIGNMENT_SINCE,
  pluginStatusBarItemPatchSchema
} from '../contributions/plugin-status-bar-item-contribution'
import { PLUGIN_SCHEMA_NEWEST_SINCE } from '../installation/plugin-host-version'
import { PLUGIN_CATALOG_FILENAME, pluginCatalogSchema } from '../catalog/plugin-catalog'
import { pluginCatalogReleaseEntry } from '../catalog/plugin-catalog-release'
import { validatePluginFile } from '../installation/plugin-file-validation'
import { parseHostPluginManifest, parsePluginManifest } from './plugin-manifest'
import { satisfiesOrcaEngineRange } from './plugin-manifest-engine-range'
import { pluginEngineFloor } from './plugin-engine-floor'
import {
  PLUGIN_KEYWORDS_SINCE,
  PLUGIN_PANEL_PATH_ICON_SINCE,
  PLUGIN_PANEL_UI_SINCE,
  PLUGIN_SCHEMA_SINCE_V1
} from './plugin-schema-field-docs'

const since = (version: string) => ({ 'x-orca-since': version })

// Why synthetic: each option and field carries its own release, so the floor shows which
// option the walk took.
const icon = z.union([
  z.enum(['old', 'shared']).meta(since('1.0.0')),
  z.enum(['shared', 'newer']).meta(since('3.0.0')),
  z
    .strictObject({
      path: z.string(),
      mode: z.enum(['stroke', 'fill']).optional().meta(since('5.0.0'))
    })
    .meta(since('4.0.0'))
])
const schema = z.object({
  name: z.string().meta(since('0.1.0')),
  panels: z.array(z.object({ icon: icon.optional() })).optional()
})

function floorOf(panels: unknown[]) {
  return pluginEngineFloor(schema, { name: 'x', panels })
}

describe('pluginEngineFloor through a union', () => {
  it('walks only the option the value matches', () => {
    expect(floorOf([{ icon: 'old' }])).toEqual({ version: '1.0.0', field: 'panels[0].icon' })
    expect(floorOf([{ icon: 'newer' }])).toEqual({ version: '3.0.0', field: 'panels[0].icon' })
    expect(floorOf([{ icon: { path: 'M0 0' } }])).toEqual({
      version: '4.0.0',
      field: 'panels[0].icon'
    })
  })

  it('takes the first matching option when several match', () => {
    expect(floorOf([{ icon: 'shared' }])).toEqual({ version: '1.0.0', field: 'panels[0].icon' })
  })

  it('descends into the matched option, so its own fields raise the floor', () => {
    expect(floorOf([{ icon: { path: 'M0 0', mode: 'fill' } }])).toEqual({
      version: '5.0.0',
      field: 'panels[0].icon.mode'
    })
  })

  it('adds nothing for a value no option matches', () => {
    expect(floorOf([{ icon: { path: 'M0 0', color: 'red' } }])).toEqual({
      version: '0.1.0',
      field: 'name'
    })
    expect(floorOf([{ icon: 42 }])).toEqual({ version: '0.1.0', field: 'name' })
  })

  it('reports the newest panel across the array, at its index', () => {
    expect(floorOf([{ icon: 'old' }, { icon: { path: 'M0 0' } }, { icon: 'newer' }])).toEqual({
      version: '4.0.0',
      field: 'panels[1].icon'
    })
  })
})

describe('pluginEngineFloor for real panel icons', () => {
  const floor = (value: unknown) =>
    pluginEngineFloor(pluginPanelContributionSchema, { icon: value })

  it('sets the path icon floor past the published v1.4.273, which rejects path icon manifests', () => {
    // Why pinned: v1.4.273 is the latest published release and rejects a format-2 path-icon
    // manifest outright. An older client can also show the `puzzle` fallback for a panel that a
    // newer host accepts. Re-check this value when the release that carries path icons ships.
    expect(PLUGIN_PANEL_PATH_ICON_SINCE).toBe('1.4.274')
  })

  it('needs the path icon release only for a path icon', () => {
    expect(floor({ path: 'M4 4h16v16H4z' })).toEqual({
      version: PLUGIN_PANEL_PATH_ICON_SINCE,
      field: 'icon'
    })
    expect(floor('link')).toEqual({ version: PLUGIN_PANEL_UI_SINCE, field: 'icon' })
    expect(floor('database')).toEqual({ version: PLUGIN_SCHEMA_SINCE_V1, field: 'icon' })
  })

  it('leaves an undrawable path icon to the raw-manifest floor check', () => {
    // Why: the icon is dropped before this walk; pluginPanelIconEngineFloorError covers it.
    expect(floor({ path: 'M1. 2' })?.version).not.toBe(PLUGIN_PANEL_PATH_ICON_SINCE)
  })
})

describe('status bar item alignment', () => {
  const parseItems = (orca: string, ...alignments: string[]) =>
    parsePluginManifest({
      manifestVersion: 2,
      execution: 'declarative',
      id: 'demo',
      publisher: 'samples',
      name: 'Demo',
      version: '1.0.0',
      engines: { orca },
      contributes: {
        statusBarItems: alignments.length
          ? alignments.map((alignment, index) => ({ id: `mode-${index}`, text: 'Mode', alignment }))
          : [{ id: 'mode', text: 'Mode' }]
      }
    })

  it('requires the alignment engine floor only when declared, covers this build, and forbids runtime patches', () => {
    expect(
      satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${PLUGIN_STATUS_BAR_ALIGNMENT_SINCE}`)
    ).toBe(true)
    expect(parseItems('>=1.4.248')).toMatchObject({ ok: true })
    expect(parseItems('>=1.4.248', 'left')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/statusBarItems\[0\]\.alignment.*1\.4\.300/)
    })
    expect(parseItems('>=1.4.300', 'left', 'right')).toMatchObject({
      ok: true,
      manifest: { contributes: { statusBarItems: [{ alignment: 'left' }, { alignment: 'right' }] } }
    })
    expect(parseItems('>=1.4.300', 'center')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/alignment/)
    })
    expect(pluginStatusBarItemPatchSchema.safeParse({ alignment: 'left' }).success).toBe(false)
  })
})

describe('manifest and catalog keywords', () => {
  const parseWithKeywords = (orca: string, keywords?: unknown) =>
    parsePluginManifest({
      manifestVersion: 2,
      execution: 'data',
      id: 'demo',
      publisher: 'samples',
      name: 'Demo',
      version: '1.0.0',
      engines: { orca },
      ...(keywords !== undefined ? { keywords } : {})
    })

  it('enforces engine floor, bounds, uniqueness and display-text safety on manifest keywords', () => {
    expect(satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${PLUGIN_KEYWORDS_SINCE}`)).toBe(
      true
    )
    expect(parseWithKeywords('>=1.4.245')).toMatchObject({ ok: true })
    expect(parseWithKeywords('>=1.4.245', [])).toMatchObject({
      ok: false,
      error: expect.stringMatching(/keywords.*1\.4\.322/)
    })
    expect(parseWithKeywords('>=1.4.322', [])).toMatchObject({
      ok: true,
      manifest: { keywords: [] }
    })
    expect(parseWithKeywords('>=1.4.245', ['snippets'])).toMatchObject({
      ok: false,
      error: expect.stringMatching(/keywords.*1\.4\.322/)
    })
    expect(
      parsePluginManifest({
        manifestVersion: 1,
        pluginApi: 1,
        id: 'legacy',
        publisher: 'samples',
        name: 'Legacy',
        version: '1.0.0',
        engines: { orca: '>=1.4.160' },
        keywords: ['legacy\nmetadata']
      })
    ).toMatchObject({ ok: true })
    expect(
      parseHostPluginManifest({
        manifestVersion: 1,
        pluginApi: 1,
        id: 'legacy',
        publisher: 'samples',
        name: 'Legacy',
        version: '1.0.0',
        engines: { orca: '>=1.4.160' },
        keywords: 'legacy meta'
      })
    ).toMatchObject({ ok: true })
    const valid = parseWithKeywords('>=1.4.322', [' snippets ', 'hotkeys'])
    expect(valid).toMatchObject({ ok: true, manifest: { keywords: ['snippets', 'hotkeys'] } })
    if (valid.ok) {
      expect(
        pluginCatalogReleaseEntry(valid.manifest, {
          commit: 'a'.repeat(40),
          contentHash: 'b'.repeat(64)
        })
      ).toMatchObject({ keywords: ['snippets', 'hotkeys'] })
    }
    expect(parseWithKeywords('>=1.4.322', ['Snippets', 'snippets'])).toMatchObject({ ok: false })
    expect(
      parseWithKeywords(
        '>=1.4.322',
        Array.from({ length: 13 }, (_, index) => `kw-${index}`)
      )
    ).toMatchObject({ ok: false })
    expect(parseWithKeywords('>=1.4.322', ['a'.repeat(33)])).toMatchObject({ ok: false })
    expect(parseWithKeywords('>=1.4.322', ['   '])).toMatchObject({ ok: false })
    expect(parseWithKeywords('>=1.4.322', ['bad\u200Bkeyword'])).toMatchObject({ ok: false })
  })

  it('parses catalog release keywords tolerantly while strict validation rejects bad lists', () => {
    const baseRelease = {
      version: '1.0.0',
      commit: 'a'.repeat(40),
      contentHash: 'b'.repeat(64),
      execution: 'data',
      minimumOrca: '1.4.322'
    }
    const catalog = (keywords: unknown) => ({
      catalogVersion: 2,
      name: 'Community',
      owner: 'acme',
      plugins: [
        {
          id: 'acme.demo',
          source: { kind: 'git', url: 'https://github.com/acme/demo.git', ref: 'main' },
          releases: [{ ...baseRelease, keywords }]
        }
      ]
    })

    const tolerant = pluginCatalogSchema.parse(
      catalog(['snippets', 'Snippets', '   ', 'a'.repeat(33), 'hotkeys'])
    )
    expect(tolerant.plugins[0]?.releases?.[0]?.keywords).toEqual(['snippets', 'hotkeys'])

    expect(validatePluginFile(PLUGIN_CATALOG_FILENAME, catalog(['snippets', 'hotkeys']))).toEqual(
      []
    )
    expect(
      validatePluginFile(PLUGIN_CATALOG_FILENAME, catalog(['snippets', 'Snippets']))
    ).toContainEqual(expect.stringMatching(/releases\[0\]\.keywords/))
    expect(validatePluginFile(PLUGIN_CATALOG_FILENAME, catalog(['bad\nkeyword']))).toContainEqual(
      expect.stringMatching(/keywords\[0\]/)
    )
  })
})
