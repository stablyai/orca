import { describe, expect, it } from 'vitest'
import { parsePluginImageUrl, pluginInstalledImageUrl, pluginShaImageUrl } from './plugin-image-url'

const HASH = 'a'.repeat(64)

describe('parsePluginImageUrl', () => {
  it('round-trips installed and catalog image URLs', () => {
    const installed = pluginInstalledImageUrl('owner/plugin name', HASH, 'icon')
    expect(parsePluginImageUrl(installed)).toEqual({
      kind: 'installed',
      pluginKey: 'owner/plugin name',
      contentHash: HASH,
      slot: 'icon'
    })
    expect(parsePluginImageUrl(pluginShaImageUrl(HASH))).toEqual({
      kind: 'sha',
      sha256: HASH
    })
  })

  it('rejects malformed percent-encoding without throwing', () => {
    expect(parsePluginImageUrl(`orca-plugin-image://installed/%ZZ/${HASH}/icon`)).toBeNull()
    expect(parsePluginImageUrl(`orca-plugin-image://installed/%E0%A4%A/${HASH}/icon`)).toBeNull()
    expect(parsePluginImageUrl('not a plugin image URL')).toBeNull()
  })
})
