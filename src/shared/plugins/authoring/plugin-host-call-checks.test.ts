import { describe, expect, it } from 'vitest'
import type { PluginManifest } from '../manifest/plugin-manifest'
import { PLUGIN_HOST_API_1_11_SINCE } from '../workers/plugin-host-api-1-11'
import { pluginHostCallFindings } from './plugin-host-call-checks'

const readWorker = (code: string) => async (): Promise<{ text: string }> => ({ text: code })

/** Only the fields the call check reads; the rest of the manifest never loads. */
function manifestWith(enginesOrca: string): PluginManifest {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pluginHostCallFindings reads only engines, main and contributes entries.
  return {
    engines: { orca: enginesOrca },
    main: 'dist/main.mjs',
    contributes: { panels: [], customEditors: [] }
  } as unknown as PluginManifest
}

describe('pluginHostCallFindings engines floor for projectGroup.list', () => {
  it('warns when an unguarded call needs a release newer than engines.orca', async () => {
    const findings = await pluginHostCallFindings(
      manifestWith('>=1.4.269'),
      readWorker(`export async function run(host) { return host.call('projectGroup.list', {}) }`)
    )
    expect(
      findings.warnings.some(
        (warning) =>
          warning.includes('projectGroup.list') && warning.includes(PLUGIN_HOST_API_1_11_SINCE)
      )
    ).toBe(true)
  })

  it('stays silent when engines.orca already meets the release', async () => {
    const findings = await pluginHostCallFindings(
      manifestWith(`>=${PLUGIN_HOST_API_1_11_SINCE}`),
      readWorker(`export async function run(host) { return host.call('projectGroup.list', {}) }`)
    )
    expect(findings.warnings.some((warning) => warning.includes('projectGroup.list'))).toBe(false)
  })

  it('exempts a call guarded by orca.host.has', async () => {
    const findings = await pluginHostCallFindings(
      manifestWith('>=1.4.269'),
      readWorker(`export async function run(host) {
        if (host.has('projectGroup.list')) return host.call('projectGroup.list', {})
        return null
      }`)
    )
    expect(findings.warnings.some((warning) => warning.includes('projectGroup.list'))).toBe(false)
  })
})
