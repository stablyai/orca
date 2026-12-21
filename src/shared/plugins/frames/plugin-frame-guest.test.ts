import { describe, expect, it } from 'vitest'
import {
  isPluginFrameOriginUrl,
  parsePluginFrameUrl,
  pluginFrameKey,
  pluginFrameUrl
} from './plugin-frame-guest'

// Why `https:`: Node parses hosts of special schemes the way Chromium parses a `standard` custom scheme.
const asStandardSchemeUrl = (url: string): URL =>
  new URL(url.replace(/^orca-plugin-frame:/, 'https:'))

describe('plugin frame URLs', () => {
  it('covers an all-digit frame key', () => {
    expect(pluginFrameKey('local.obsidian-notes')).toBe('0951659575338645')
  })

  it.each(['local.obsidian-notes', 'local.sample-panel'])('round-trips %s', (pluginKey) => {
    const frameKey = pluginFrameKey(pluginKey)
    const url = pluginFrameUrl(frameKey, 'panel/index.html')
    expect(() => asStandardSchemeUrl(url)).not.toThrow()
    expect(parsePluginFrameUrl(url)?.frameKey).toBe(frameKey)
    expect(isPluginFrameOriginUrl(url, frameKey)).toBe(true)
  })

  it('gives each frame key exactly one host', () => {
    expect(parsePluginFrameUrl('orca-plugin-frame://nca2d129b387a8b63/a.html')).toBeNull()
    expect(parsePluginFrameUrl('orca-plugin-frame://0951659575338645/a.html')).toBeNull()
  })
})
