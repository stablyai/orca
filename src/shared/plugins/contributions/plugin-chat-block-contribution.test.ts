import { expect, it } from 'vitest'
import { parsePluginManifest } from '../manifest/plugin-manifest'

const entry = { language: 'timeline', entry: 'timeline.wasm' }
const manifest = {
  manifestVersion: 2,
  execution: 'sandboxed-ui',
  id: 'time',
  publisher: 'examples',
  name: 'Timeline',
  version: '1.0.0',
  engines: { orca: '>=1.4.315' },
  contributes: { chatBlocks: [entry] }
}

it('requires approval for executable content before a plugin can claim a chat language', () => {
  expect(parsePluginManifest(manifest)).toMatchObject({ ok: true })
  expect(parsePluginManifest({ ...manifest, execution: 'data' })).toMatchObject({
    ok: false,
    error: expect.stringMatching(/sandboxed-ui/)
  })
  expect(parsePluginManifest({ ...manifest, manifestVersion: 1, pluginApi: 1 })).toMatchObject({
    ok: false
  })
})

it('rejects ambiguous declarations, built-in previews and escaping renderer paths', () => {
  for (const chatBlocks of [
    [entry, entry],
    [{ ...entry, language: 'mermaid' }],
    [{ ...entry, entry: '../renderer.wasm' }]
  ]) {
    expect(parsePluginManifest({ ...manifest, contributes: { chatBlocks } })).toMatchObject({
      ok: false
    })
  }
})
