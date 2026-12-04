// An agent copy picked under "Runs as" in the new-workspace composer opens on its own Chat or CLI.
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { getGoldenStubAgentLaunchEnv } from '../../golden-journeys/golden-stub-agent'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'

// The fixture's stub `claude` makes Claude a detected agent, so the composer offers it and its copy.
test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

async function openComposerWithCopy(
  page: Parameters<Parameters<typeof test>[2]>[0]['orcaPage'],
  base: 'chat' | 'terminal'
) {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await page.evaluate(async (surface) => {
    await window.__store?.getState().updateSettings({
      agentDefaultSurface: surface,
      defaultTuiAgent: 'claude',
      // The copy saves the other surface than its base agent.
      agentCopies: [
        { id: 'claude.copy', name: 'Claude Copy', agent: 'claude', chat: surface !== 'chat' }
      ]
    })
    window.__store?.getState().openModal('new-workspace-composer')
  }, base)
  const dialog = page.getByRole('dialog')
  const runsAs = dialog.getByRole('radiogroup', { name: 'Runs as' })
  await expect(runsAs).toBeVisible({ timeout: 20_000 })
  return { runsAs, trigger: dialog.getByRole('button', { name: /^Select agent, Claude/ }) }
}

test('a CLI copy of a Chat agent shows CLI once picked, and Chat again for the agent', async ({
  orcaPage: page
}) => {
  test.setTimeout(120_000)
  const { runsAs, trigger } = await openComposerWithCopy(page, 'chat')
  await expect(trigger).toHaveAccessibleName(/\(Chat\)/, { timeout: 20_000 })

  await runsAs.getByRole('radio', { name: 'Claude Copy' }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/\(CLI\)/)

  await runsAs.getByRole('radio', { name: 'Claude', exact: true }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/\(Chat\)/)
})

test('a Chat copy of a CLI agent shows Chat once picked', async ({ orcaPage: page }) => {
  test.setTimeout(120_000)
  const { runsAs, trigger } = await openComposerWithCopy(page, 'terminal')
  await expect(trigger).toHaveAccessibleName(/\(CLI\)/, { timeout: 20_000 })

  await runsAs.getByRole('radio', { name: 'Claude Copy' }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/\(Chat\)/)
})
