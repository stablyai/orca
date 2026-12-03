import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'

test('Add project defaults to the available configured WSL host @golden', async ({ orcaPage }) => {
  test.skip(process.platform !== 'win32', 'WSL project defaults apply on Windows desktop')
  await orcaPage.setViewportSize({ width: 1440, height: 900 })
  await orcaPage.evaluate(async () => {
    const store = window.__store!
    await store.getState().updateSettings({
      uiLanguage: 'en',
      activeRuntimeEnvironmentId: null,
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'ubuntu' }
    })
    store.setState({
      wslHostServerFiles: 'present',
      runtimeEnvironments: [
        {
          id: 'test-managed-runtime',
          name: 'Development Linux',
          source: 'manual',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          preferredEndpointId: 'test',
          endpoints: [],
          orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 4100, remotePort: 4200 }
        }
      ],
      runtimeStatusByEnvironmentId: new Map([
        [
          'test-managed-runtime',
          {
            checkedAt: 1,
            status: null,
            snapshot: {
              environmentId: 'test-managed-runtime',
              pairingRevision: 1,
              sequence: 1,
              checkedAt: 1,
              status: null,
              verification: 'verified',
              transport: 'ready'
            }
          }
        ]
      ])
    })
  })

  await orcaPage.getByRole('button', { name: 'Add project', exact: true }).click()
  await expect(orcaPage.getByRole('menuitem', { name: /^Project host:/ })).toHaveAccessibleName(
    'Project host: Development Linux'
  )
})
