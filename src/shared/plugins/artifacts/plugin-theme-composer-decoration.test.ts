import { expect, it } from 'vitest'
import { strictPluginArtifactErrors } from '../authoring/plugin-strict-artifact-checks'
import { pluginManifestSchema } from '../manifest/plugin-manifest'
import { tolerantComposerDecorationRegistration } from './plugin-theme-composer-decoration'

it('resolves a Windows corner path against portable plugin file names', () => {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 2,
    id: 'winter',
    name: 'Winter',
    version: '1.0.0',
    engines: { orca: '>=1.4.300' },
    execution: 'data',
    capabilities: [],
    contributes: { themes: [{ id: 'ice', title: 'Ice', path: 'ice.json' }] }
  })
  const theme = {
    base: 'dark',
    tokens: { '--background': '#101010', '--foreground': '#fafafa' },
    composerDecoration: { cornerPath: 'images\\frost.webp' }
  }
  const files = new Map([
    ['ice.json', JSON.stringify(theme)],
    ['images/frost.webp', '']
  ])
  const validate = () => strictPluginArtifactErrors(manifest, (path) => files.get(path) ?? null)
  expect(validate()).toEqual([])
  files.delete('images/frost.webp')
  expect(validate()).toEqual([expect.stringContaining('frost.webp')])
})

it('keeps only installed composer image slots from a paired host', () => {
  const parse = (value: unknown) => tolerantComposerDecorationRegistration.parse(value)
  const url = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer'
  const spriteUrl = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer-sprite'
  const cornerUrl = 'orca-plugin-image://installed/acme.theme/dev/theme-0-composer-corner'
  expect(parse({ url, spriteUrl, cornerUrl })).toEqual({ url, spriteUrl, cornerUrl })
  expect(parse({ url: 'https://example.org/strip', cornerUrl, spriteUrl })).toEqual({ cornerUrl })
  expect(parse({ url, cornerUrl: 'https://example.org/corner' })).toEqual({ url })
  expect(parse({ cornerUrl: spriteUrl })).toBeUndefined()
  expect(parse({ url, spriteUrl: 'https://example.org/image.png' })).toEqual({ url })
  expect(parse({ url: 'orca-plugin-image://installed/acme.theme/dev/theme-0' })).toBeUndefined()
  expect(parse({ url: 'orca-plugin-image://installed/%/dev/theme-0-composer' })).toBeUndefined()
})
