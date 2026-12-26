import { describe, expect, it } from 'vitest'
import { parsePluginFrameUrl } from './plugin-frame-guest'

describe('plugin frame URLs', () => {
  it('gives each frame key exactly one host', () => {
    expect(parsePluginFrameUrl('orca-plugin-frame://nca2d129b387a8b63/a.html')).toBeNull()
    expect(parsePluginFrameUrl('orca-plugin-frame://0951659575338645/a.html')).toBeNull()
  })
})
