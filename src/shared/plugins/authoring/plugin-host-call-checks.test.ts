import { describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '../manifest/plugin-manifest'
import { pluginHostCallFindings } from './plugin-host-call-checks'

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'demo',
  publisher: 'samples',
  name: 'Demo',
  version: '1.0.0',
  engines: { orca: '>=1.0.0' },
  pluginApi: 1,
  capabilities: [],
  contributes: { panels: [{ id: 'panel', title: 'Panel', entry: 'panel.html' }] }
})

describe('pluginHostCallFindings', () => {
  it.each(['Istatistik', 'İstatistik'])(
    'follows a panel script after the title %s',
    async (title) => {
      const files = new Map([
        ['panel.html', `<title>${title}</title><script src="./panel.js"></script>`],
        ['panel.js', "orca.host.call('workspace.notAMethod')"]
      ])
      const findings = await pluginHostCallFindings(manifest, async (path) => {
        const text = files.get(path)
        return text === undefined ? null : { text }
      })

      expect(findings.errors).toEqual([
        expect.stringContaining('calls host method "workspace.notAMethod"')
      ])
    }
  )
})
